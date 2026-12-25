import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendJobLine,
  createJobRecord,
  finalizeJobRecord,
  isCancellableJob,
  UNCANCELLABLE_COMMANDS,
  getLatestJobProgress,
  getOverallPercent,
  loadJobHistory,
  saveJobHistory,
  savePendingJobs,
} from "./jobStore";

describe("createJobRecord", () => {
  it("creates a job with the given command and running status", () => {
    const job = createJobRecord("start");
    expect(job.command).toBe("start");
    expect(job.status).toBe("running");
    expect(job.exitCode).toBeNull();
    expect(job.finishedAt).toBeNull();
    expect(job.rawLines).toHaveLength(0);
    expect(job.progress).toHaveLength(0);
  });

  it("accepts optional serverId and serverName", () => {
    const job = createJobRecord("stop", { serverId: "tf2-main", serverName: "TF2 Main" });
    expect(job.serverId).toBe("tf2-main");
    expect(job.serverName).toBe("TF2 Main");
  });

  it("defaults serverId and serverName to null when not provided", () => {
    const job = createJobRecord("status");
    expect(job.serverId).toBeNull();
    expect(job.serverName).toBeNull();
  });

  it("generates a unique id each call", () => {
    const a = createJobRecord("start");
    const b = createJobRecord("start");
    expect(a.id).not.toBe(b.id);
  });
});

describe("appendJobLine", () => {
  it("adds the line to rawLines", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, "Preparing update...");
    expect(job.rawLines).toEqual(["Preparing update..."]);
  });

  it("parses progress for lines that match", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, " 50.0% 50 / 100");
    expect(job.progress).toHaveLength(1);
    expect(job.progress[0]?.step).toBe("downloading");
    expect(job.progress[0]?.percent).toBe(50);
  });

  it("does not add to progress for non-matching lines", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, "L 05/01/2026 - heartbeat stable");
    expect(job.rawLines).toHaveLength(1);
    expect(job.progress).toHaveLength(0);
  });

  it("is immutable — returns a new object each time", () => {
    const original = createJobRecord("start");
    const updated = appendJobLine(original, "line 1");
    expect(updated).not.toBe(original);
    expect(original.rawLines).toHaveLength(0);
  });

  it("accumulates multiple lines in order", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, " 25.0% 25 / 100");
    job = appendJobLine(job, " 75.0% 75 / 100");
    job = appendJobLine(job, "Applying files...");
    expect(job.rawLines).toHaveLength(3);
    expect(job.progress).toHaveLength(3);
    expect(job.progress[2]?.step).toBe("applying");
  });
});

describe("finalizeJobRecord", () => {
  it("marks a cancelled job cancelled whatever its exit code", () => {
    expect(finalizeJobRecord(createJobRecord("backup"), null, true).status).toBe("cancelled");
    expect(finalizeJobRecord(createJobRecord("backup"), 0, true).status).toBe("cancelled");
    expect(finalizeJobRecord(createJobRecord("backup"), null).status).toBe("failed");
  });

  it("offers cancel only for running server jobs that cannot start a game server", () => {
    const local = { serverId: "friday", target: { transport: "local" as const } };
    for (const command of ["backup", "stop", "create", "setup", "status"]) {
      expect(isCancellableJob(createJobRecord(command, local))).toBe(true);
    }
    // Stopping start or restart part-way could stop the game server they launched.
    expect(isCancellableJob(createJobRecord("start", local))).toBe(false);
    expect(isCancellableJob(createJobRecord("restart", local))).toBe(false);
    // Stopping a restore part-way leaves a stopped server with partly restored files.
    expect(isCancellableJob(createJobRecord("restore", local))).toBe(false);
    const ssh = { serverId: "friday", target: { transport: "ssh" as const, nodeId: "n1" } };
    expect(isCancellableJob(createJobRecord("setup", ssh))).toBe(true);
    expect(isCancellableJob(createJobRecord("restart", ssh))).toBe(false);
    expect(isCancellableJob(createJobRecord("setup", { serverId: "friday" }))).toBe(false);
    expect(isCancellableJob(createJobRecord("prepare-computer", { target: { transport: "local" } }))).toBe(false);
    expect(isCancellableJob(finalizeJobRecord(createJobRecord("backup", local), 0))).toBe(false);
  });

  it("refuses cancel for exactly the server commands the desktop bridge refuses", () => {
    const actions = readFileSync("src-tauri/src/alphagsm/actions.rs", "utf8");
    const body = /pub fn cancellable\(self\) -> bool \{\s*!matches!\(\s*self,\s*([^)]*)\)/.exec(actions)?.[1];
    expect(body).toBeDefined();
    const names = new Map([...actions.matchAll(/Self::(\w+) => "([a-z-]+)",/g)].map((match) => [match[1], match[2]]));
    const rust = body!.split("|").map((variant) => names.get(variant.trim().replace(/^Self::/, "")));
    expect([...rust].sort()).toEqual([...UNCANCELLABLE_COMMANDS].sort());
    expect(rust).toContain("restore");
  });

  it("marks the job completed on exit code 0", () => {
    const job = finalizeJobRecord(createJobRecord("start"), 0);
    expect(job.status).toBe("completed");
    expect(job.exitCode).toBe(0);
    expect(job.finishedAt).not.toBeNull();
  });

  it("marks the job failed on non-zero exit code", () => {
    const job = finalizeJobRecord(createJobRecord("start"), 1);
    expect(job.status).toBe("failed");
    expect(job.exitCode).toBe(1);
  });

  it("marks the job failed on null exit code because it was interrupted", () => {
    const job = finalizeJobRecord(createJobRecord("start"), null);
    expect(job.status).toBe("failed");
    expect(job.exitCode).toBeNull();
  });
});

describe("getLatestJobProgress", () => {
  it("returns null for a job with no progress", () => {
    expect(getLatestJobProgress(createJobRecord("start"))).toBeNull();
  });

  it("returns the last progress entry", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, " 25.0% 25 / 100");
    job = appendJobLine(job, "Applying files...");
    const latest = getLatestJobProgress(job);
    expect(latest?.step).toBe("applying");
  });
});

describe("getOverallPercent", () => {
  it("returns null when no progress has a percent", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, "Preparing...");
    expect(getOverallPercent(job)).toBeNull();
  });

  it("returns the most recent percent value", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, " 25.0% 25 / 100");
    job = appendJobLine(job, " 75.0% 75 / 100");
    job = appendJobLine(job, "Applying files...");
    expect(getOverallPercent(job)).toBe(75);
  });

  it("returns null for a job with no lines", () => {
    expect(getOverallPercent(createJobRecord("update"))).toBeNull();
  });
});

describe("loadJobHistory / saveJobHistory", () => {
  const TEST_KEY = "alphagsm.jobHistory";

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("returns an empty array when nothing is stored", () => {
    expect(loadJobHistory()).toEqual([]);
  });

  it("returns an empty array for malformed data", () => {
    localStorage.setItem(TEST_KEY, "not-json");
    expect(loadJobHistory()).toEqual([]);
    localStorage.setItem(TEST_KEY, JSON.stringify({ notAnArray: true }));
    expect(loadJobHistory()).toEqual([]);
  });

  it("round-trips a job record through localStorage", () => {
    const job = finalizeJobRecord(
      appendJobLine(createJobRecord("start", { serverId: "tf2-main", serverName: "TF2" }), "line 1"),
      0,
    );
    saveJobHistory([job]);

    const loaded = loadJobHistory();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.id).toBe(job.id);
    expect(loaded[0]?.command).toBe("start");
    expect(loaded[0]?.status).toBe("completed");
    expect(loaded[0]?.serverId).toBe("tf2-main");
  });

  it("strips rawLines when saving to keep storage compact", () => {
    let job = createJobRecord("update");
    job = appendJobLine(job, "Preparing update...");
    job = appendJobLine(job, " 50.0% 50 / 100");
    saveJobHistory([job]);

    const loaded = loadJobHistory();
    expect(loaded[0]?.rawLines).toEqual([]);
    // "Preparing..." → preparing step; "50%" → downloading step — both parsed
    expect(loaded[0]?.progress).toHaveLength(2);
  });

  it("caps each saved progress message at 500 characters", () => {
    const job = { ...createJobRecord("update"), progress: [{ status: "running" as const, step: "downloading" as const, message: "x".repeat(5000) }] };
    saveJobHistory([job]);
    expect(loadJobHistory()[0]?.progress[0]?.message).toBe("x".repeat(500));
  });

  it("failed job output survives reload", () => {
    let failed = createJobRecord("update");
    let completed = createJobRecord("update");
    let cancelled = createJobRecord("backup");
    for (let i = 0; i < 60; i++) {
      failed = appendJobLine(failed, `line ${i}`);
      completed = appendJobLine(completed, `line ${i}`);
      cancelled = appendJobLine(cancelled, `line ${i}`);
    }
    saveJobHistory([
      finalizeJobRecord(failed, 1),
      finalizeJobRecord(completed, 0),
      finalizeJobRecord(cancelled, null, true),
    ]);

    const loaded = loadJobHistory();
    expect(loaded[0]?.rawLines).toEqual(Array.from({ length: 50 }, (_, i) => `line ${i + 10}`));
    expect(loaded[1]?.rawLines).toEqual([]);
    expect(loaded[2]?.rawLines).toEqual([]);
  });

  it("caps the length of each saved output line", () => {
    saveJobHistory([finalizeJobRecord(appendJobLine(createJobRecord("update"), "x".repeat(5000)), 1)]);
    expect(loadJobHistory()[0]?.rawLines).toEqual(["x".repeat(2000)]);
  });

  it("keeps saved history small enough for device storage, preferring the newest output", () => {
    const failed = Array.from({ length: 50 }, (_, i) => {
      let job = createJobRecord(`cmd-${i}`);
      for (let line = 0; line < 50; line++) job = appendJobLine(job, "\u00e9".repeat(2000));
      return finalizeJobRecord(job, 1);
    });
    saveJobHistory(failed);

    const stored = localStorage.getItem(TEST_KEY) ?? "";
    // The desktop refuses to save device state above 4 MiB in total.
    expect(new TextEncoder().encode(stored).length).toBeLessThan(2 * 1024 * 1024);
    const loaded = loadJobHistory();
    expect(loaded).toHaveLength(50);
    expect(loaded[0]?.rawLines).toHaveLength(50);
    expect(loaded[49]?.rawLines).toEqual([]);
  });

  it("does not persist the in-flight redrawing marker", () => {
    const job = appendJobLine(createJobRecord("update"), "10%", { stream: "stdout", replace: true });
    saveJobHistory([finalizeJobRecord(job, 1)]);
    savePendingJobs([{ ...job, target: { transport: "local" } }]);

    expect(localStorage.getItem(TEST_KEY)).not.toContain("redrawing");
    expect(localStorage.getItem("alphagsm.pendingJobs.v1")).not.toContain("redrawing");
  });

  it("caps saved history at 50 records", () => {
    const manyJobs = Array.from({ length: 60 }, (_, i) =>
      finalizeJobRecord(createJobRecord(`cmd-${i}`), 0),
    );
    saveJobHistory(manyJobs);

    const loaded = loadJobHistory();
    expect(loaded.length).toBe(50);
    expect(loaded[0]?.command).toBe("cmd-0");
  });
});

describe("bounded attributed job records", () => {
  it("copies SSH target attribution at creation", () => {
    const target = { transport: "ssh" as const, nodeId: "west", nodeName: "West machine" };
    const job = createJobRecord("create", { target });
    target.nodeId = "east";
    target.nodeName = "Renamed machine";
    expect(job.target).toEqual({ transport: "ssh", nodeId: "west", nodeName: "West machine" });
  });

  it("retains only recent raw lines and progress for long jobs", () => {
    let job = createJobRecord("setup");
    for (let index = 0; index < 1100; index++) {
      job = appendJobLine(job, `Preparing item ${index}`);
    }
    expect(job.rawLines).toHaveLength(1000);
    expect(job.rawLines[0]).toBe("Preparing item 100");
    expect(job.progress).toHaveLength(250);
    expect(job.progress[0]?.message).toBe("Preparing item 850");
  });

  it("round-trips attribution and useful failure diagnostics with old records still supported", () => {
    const job = {
      ...finalizeJobRecord(createJobRecord("create", { target: { transport: "ssh" as const, nodeId: "west" } }), 1),
      error: "SSH authentication failed",
    };
    saveJobHistory([job, finalizeJobRecord(createJobRecord("status"), 0)]);
    expect(loadJobHistory()[0]).toMatchObject({ target: job.target, error: job.error });
    expect(loadJobHistory()[1]?.status).toBe("completed");
  });

  it("round-trips the failure hint and kind", () => {
    const job = {
      ...finalizeJobRecord(createJobRecord("start", { serverId: "mc1" }), 3),
      error: "This server isn't set up yet.",
      errorHint: "Run Download & set up first.",
      failureKind: "not-set-up",
    };
    saveJobHistory([job]);
    expect(loadJobHistory()[0]).toMatchObject({
      error: job.error, errorHint: job.errorHint, failureKind: job.failureKind,
    });
  });
});

describe("persisted history validation", () => {
  afterEach(() => localStorage.clear());

  it("filters malformed records independently while retaining valid old and attributed neighbors", () => {
    const old = finalizeJobRecord(createJobRecord("old-local-job"), 0);
    const attributed = finalizeJobRecord(createJobRecord("ssh-job", { target: { transport: "ssh", nodeId: "west" } }), 1);
    localStorage.setItem("alphagsm.jobHistory", JSON.stringify([
      old,
      { ...old, progress: "" },
      { ...old, progress: {} },
      { ...old, rawLines: "not an array" },
      null,
      {},
      { ...old, progress: [null] },
      { ...old, progress: [{ status: "running", step: "preparing", message: {} }] },
      { ...old, rawLines: [{}] },
      { ...old, error: {} },
      { ...old, errorHint: 4 },
      { ...old, failureKind: {} },
      { ...old, target: { transport: "ssh", nodeId: {} } },
      { ...old, command: {} },
      attributed,
    ]));
    expect(loadJobHistory()).toEqual([old, attributed]);
  });

  it("keeps legacy records without arrays or the new attribution fields", () => {
    const legacy = finalizeJobRecord(createJobRecord("legacy-local-job"), null);
    const { rawLines: _rawLines, progress: _progress, ...saved } = legacy;
    localStorage.setItem("alphagsm.jobHistory", JSON.stringify([saved]));
    expect(loadJobHistory()).toEqual([{ ...saved, rawLines: [], progress: [] }]);
  });
});

describe("replaceable progress updates", () => {
  const update = { stream: "stdout", replace: true } as const;

  it("keeps one line for 500 updates followed by a normal line", () => {
    let job = createJobRecord("setup");
    for (let index = 1; index <= 500; index++) job = appendJobLine(job, `${index / 5}% ${index} / 500`, update);
    job = appendJobLine(job, "Extracting archive", { stream: "stdout" });
    expect(job.rawLines).toEqual(["100% 500 / 500", "Extracting archive"]);
    expect(getOverallPercent(job)).toBe(100);
  });

  it("appends after a normal line or an update from the other stream", () => {
    let job = appendJobLine(createJobRecord("setup"), "Fetching", { stream: "stdout" });
    job = appendJobLine(job, "5%", update);
    job = appendJobLine(job, "warning", { stream: "stderr", replace: true });
    job = appendJobLine(job, "10%", update);
    job = appendJobLine(job, "20%", update);
    expect(job.rawLines).toEqual(["Fetching", "5%", "warning", "20%"]);
  });
});
