import { persistDeviceState } from "../setup/deviceState";
import { getLocalJobState, type LocalJobState } from "../setup/setupApi";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../../platform/runtime";
import { cancelLocalJob, JOB_FINISH_EVENT, JOB_LINE_EVENT, type JobFinishEvent, type JobLineEvent } from "../local/api";
import {
  appendJobLine, createJobRecord, finalizeJobRecord, loadJobHistory, saveJobHistory,
  loadPendingJobs, savePendingJobs, MAX_HISTORY_SIZE, MAX_JOB_LINES, MAX_JOB_PROGRESS, type JobRecord, type JobTarget, type InstallIntent,
} from "./jobStore";
import { isHelpStart, summarizeJobFailure, type JobFailureSummary } from "./jobFailure";
import { cancelSshJob } from "../nodes/sshNodes";
import { errorMessage } from "../../platform/errors";

type Dispose = () => void;
const MAX_STDERR_DIAGNOSTIC_LENGTH = 4096;
/** Lines of each stream kept for summarizing a failure. */
const DIAGNOSTIC_TAIL_LINES = 40;
export type StreamingJobDependencies = {
  isNative: () => boolean;
  listenLine: (handler: (event: JobLineEvent) => void) => Promise<Dispose>;
  listenFinish: (handler: (event: JobFinishEvent) => void) => Promise<Dispose>;
  beforeInvoke?: () => Promise<void>;
  loadPending?: () => JobRecord[];
  savePending?: (jobs: readonly JobRecord[]) => void;
  reconcile?: (jobId: string) => Promise<LocalJobState>;
  cancel?: (jobId: string, target?: JobTarget) => Promise<void>;
  loadHistory?: () => JobRecord[];
  saveHistory?: (jobs: JobRecord[]) => void;
};
export type SharedJobsSnapshot = {
  readonly activeJobs: readonly JobRecord[];
  readonly history: readonly JobRecord[];
  readonly jobs: readonly JobRecord[];
};
export type InvokeStreamingJob = (jobId: string) => Promise<string>;
/** The last diagnostic lines of one stream, frozen once AlphaGSM starts printing its help dump. */
type DiagnosticTail = { lines: string[]; inHelp: boolean; redrawing: boolean };
type Collector = { job: JobRecord; settled: boolean; disposers: Dispose[]; stdoutTail: DiagnosticTail; stderrTail: DiagnosticTail };

function newTail(): DiagnosticTail {
  return { lines: [], inHelp: false, redrawing: false };
}
function newCollector(job: JobRecord): Collector {
  return { job, settled: false, disposers: [], stdoutTail: newTail(), stderrTail: newTail() };
}
// AlphaGSM prints the reason first and then up to ~100 lines of help, so lines from the help start on are not kept.
function remember(tail: DiagnosticTail, line: string, replace = false) {
  if (!tail.inHelp && isHelpStart(line)) tail.inHelp = true;
  if (tail.inHelp) return;
  // Redrawn progress keeps one slot, so it cannot push the reason out.
  if (replace && tail.redrawing) tail.lines.pop();
  tail.redrawing = replace;
  tail.lines.push(line.slice(0, MAX_STDERR_DIAGNOSTIC_LENGTH));
  if (tail.lines.length > DIAGNOSTIC_TAIL_LINES) tail.lines.shift();
}

/** The machine an SSH job runs on, as the user knows it. */
function machineName(target: JobTarget | undefined, host?: string): string {
  if (target?.transport !== "ssh") return host ?? "the remote machine";
  return target.nodeName ?? host ?? target.nodeId;
}

type FailureSummary = Omit<JobFailureSummary, "kind"> & { kind: string };

/** A classified SSH failure says more than AlphaGSM's output can. */
function summarizeSshFailure(failure: NonNullable<JobFinishEvent["failure"]>, target?: JobTarget): FailureSummary {
  if (failure.kind !== "connection-lost") return { kind: failure.kind, message: failure.message };
  return {
    kind: failure.kind,
    message: `The connection to ${machineName(target, failure.host)} was lost; the operation may still be running there`,
    hint: "Check the server's status before trying again.",
  };
}

function immutableJob(job: JobRecord): JobRecord {
  const rawLines = job.rawLines.slice(-MAX_JOB_LINES);
  const progress = job.progress.slice(-MAX_JOB_PROGRESS).map((entry) => Object.freeze({ ...entry }));
  Object.freeze(rawLines);
  Object.freeze(progress);
  return Object.freeze({
    ...job,
    ...(job.install ? { install: Object.freeze({ ...job.install }) } : {}),
    ...(job.target ? { target: Object.freeze({ ...job.target }) } : {}),
    rawLines,
    progress,
  });
}

/** Owns native collection independently of whichever page currently displays it. */
export function createStreamingJobRegistry(dependencies: StreamingJobDependencies) {
  const active = new Map<string, Collector>();
  const subscribers = new Set<() => void>();
  const persist = dependencies.saveHistory ?? saveJobHistory;
  let history = (dependencies.loadHistory ?? loadJobHistory)().slice(0, MAX_HISTORY_SIZE).map(immutableJob);
  let snapshot: SharedJobsSnapshot;
  let checkpointError: string | null = null;

  function cacheSnapshot() {
    const activeJobs = [...active.values()].map(({ job }) => job).reverse();
    snapshot = Object.freeze({
      activeJobs: Object.freeze(activeJobs),
      history: Object.freeze([...history]),
      jobs: Object.freeze([...activeJobs, ...history]),
    });
  }
  function publish() {
    cacheSnapshot();
    try {
      dependencies.savePending?.(snapshot.activeJobs);
      checkpointError = null;
    } catch (error) {
      checkpointError = errorMessage(error, "Setup progress could not be saved.");
    }
    for (const subscriber of subscribers) subscriber();
  }
  function archive(job: JobRecord) {
    history = [job, ...history.filter((entry) => entry.id !== job.id)].slice(0, MAX_HISTORY_SIZE);
    persist(history);
  }
  function settle(collector: Collector, exitCode: number | null, error?: string, summary?: FailureSummary, cancelled = false) {
    if (collector.settled) return;
    collector.settled = true;
    // A summary is presentation of output already in rawLines, so it is not appended as another output line.
    const job = summary ? {
      ...collector.job,
      error: summary.message,
      errorHint: summary.hint ?? null,
      failureKind: summary.kind,
    } : error ? {
      ...(collector.job.rawLines[collector.job.rawLines.length - 1] === error
        ? collector.job
        : appendJobLine(collector.job, error)),
      error,
    } : collector.job;
    collector.job = immutableJob(finalizeJobRecord(job, exitCode, cancelled));
    active.delete(job.id);
    for (const dispose of collector.disposers.splice(0)) {
      try { dispose(); } catch { /* Release the remaining listeners even if one disposer fails. */ }
    }
    archive(collector.job);
    publish();
  }
  function acquired(collector: Collector, dispose: Dispose) {
    if (collector.settled) dispose();
    else collector.disposers.push(dispose);
  }
  async function collect(collector: Collector, invoke: InvokeStreamingJob, newOperation = true) {
    const id = collector.job.id;
    try {
      acquired(collector, await dependencies.listenLine((event) => {
        if (collector.settled || event.jobId !== id) return;
        remember(event.stream === "stderr" ? collector.stderrTail : collector.stdoutTail, event.line, event.replace);
        collector.job = immutableJob(appendJobLine(collector.job, event.line, event));
        publish();
      }));
      if (collector.settled) return id;
      acquired(collector, await dependencies.listenFinish((event) => {
        if (event.jobId !== id) return;
        // Cancelled is not failed: there is no failure reason to summarize.
        if (event.cancelled) {
          const { target } = collector.job;
          if (target?.transport === "ssh") {
            // Closing the connection does not stop what runs on the machine.
            collector.job = immutableJob({
              ...collector.job,
              error: `The connection was closed, but the operation may still be running on ${machineName(target)}.`,
            });
          }
          settle(collector, event.exitCode, undefined, undefined, true);
          return;
        }
        if (event.exitCode === 0) {
          settle(collector, 0);
          return;
        }
        if (event.failure) {
          settle(collector, event.exitCode, undefined, summarizeSshFailure(event.failure, collector.job.target));
          return;
        }
        settle(collector, event.exitCode, undefined, summarizeJobFailure({
          stdout: collector.stdoutTail.lines,
          stderr: collector.stderrTail.lines,
          exitCode: event.exitCode,
          command: collector.job.command,
          serverId: collector.job.serverId,
        }));
      }));
      if (collector.settled) return id;
      if (newOperation) {
        if (checkpointError) throw new Error(checkpointError);
        await dependencies.beforeInvoke?.();
      }
      await invoke(id);
    } catch (error) {
      const message = errorMessage(error, "Unable to start job.");
      settle(collector, 1, message);
    }
    return id;
  }
  if (dependencies.isNative()) {
    for (const pending of dependencies.loadPending?.() ?? []) {
      if (history.some((job) => job.id === pending.id)) continue;
      const collector = newCollector(immutableJob(pending));
      active.set(pending.id, collector);
      void Promise.resolve().then(() => collect(collector, async (id) => {
        if (pending.target?.transport !== "local" || !dependencies.reconcile) {
          settle(collector, 1, "The connection ended. Check the server on its machine before retrying setup.");
          return id;
        }
        const current = await dependencies.reconcile(id);
        for (const line of current.lines) collector.job = immutableJob(appendJobLine(collector.job, line));
        if (!collector.settled) {
          if (current.status === "running") publish();
          else if (current.status === "completed") settle(collector, 0);
          else if (current.status === "cancelled") settle(collector, current.exitCode, undefined, undefined, true);
          else {
            // The native job state does not separate streams. Treat its merged lines as stderr,
            // where the improved CLI's Error:/Hint: lines are recognised.
            const tail = newTail();
            for (const line of current.lines) remember(tail, line);
            const exitCode = current.status === "interrupted" ? null : current.exitCode ?? 1;
            settle(collector, exitCode, undefined, summarizeJobFailure({
              stdout: [], stderr: tail.lines, exitCode, command: collector.job.command, serverId: collector.job.serverId,
            }));
          }
        }
        return id;
      }, false));
    }
  }
  cacheSnapshot();

  return {
    getSnapshot: () => snapshot,
    subscribe: (subscriber: () => void) => {
      subscribers.add(subscriber);
      return () => { subscribers.delete(subscriber); };
    },
    startJob: (
      command: string,
      serverId: string | null,
      serverName: string | undefined,
      invoke: InvokeStreamingJob,
      target?: JobTarget,
      install?: InstallIntent,
    ): { jobId: string; completion: Promise<string> } | null => {
      if (!dependencies.isNative()) return null;
      const job = immutableJob(createJobRecord(command, { serverId: serverId ?? undefined, serverName, target, install }));
      const collector = newCollector(job);
      active.set(job.id, collector);
      publish();
      // Let the originating hook select this ID before asynchronous collection begins.
      const completion = Promise.resolve().then(() => collect(collector, invoke));
      return { jobId: job.id, completion };
    },
    /** Ask the desktop to stop a running job; the finish event then reports it as cancelled. */
    cancelJob: async (jobId: string): Promise<void> => {
      if (!dependencies.cancel) throw new Error("This job can't be cancelled.");
      await dependencies.cancel(jobId, active.get(jobId)?.job.target);
    },
    addHistoryJob: (job: JobRecord) => {
      if (active.has(job.id)) return;
      archive(immutableJob(job));
      publish();
    },
    clearHistory: () => {
      history = [];
      persist(history);
      publish();
    },
  };
}

export type StreamingJobRegistry = ReturnType<typeof createStreamingJobRegistry>;

// Event constants and native registration are deliberately read only when a job starts.
export const streamingJobRegistry = createStreamingJobRegistry({
  isNative: isTauriRuntime,
  beforeInvoke: persistDeviceState,
  loadPending: loadPendingJobs,
  savePending: savePendingJobs,
  reconcile: getLocalJobState,
  cancel: (jobId, target) => (target?.transport === "ssh" ? cancelSshJob(jobId) : cancelLocalJob(jobId)),
  listenLine: (handler) => listen<JobLineEvent>(JOB_LINE_EVENT, (event) => handler(event.payload)),
  listenFinish: (handler) => listen<JobFinishEvent>(JOB_FINISH_EVENT, (event) => handler(event.payload)),
});
