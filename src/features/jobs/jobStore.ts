import { queueDeviceState } from "../setup/deviceState";
import type { JobProgress } from "../../domain/models";
import { parseProgressLine } from "./progressParser";

export type JobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type JobTarget =
  | { transport: "local" }
  | { transport: "ssh"; nodeId: string; nodeName?: string };

export type InstallIntent = { moduleId: string; runSetup: boolean; installDirectory?: string };

export type JobRecord = {
  id: string;
  command: string;
  serverId: string | null;
  serverName: string | null;
  startedAt: number;
  finishedAt: number | null;
  status: JobStatus;
  exitCode: number | null;
  progress: JobProgress[];
  rawLines: string[];
  /** Set while the last raw line is a progress update from this stream. */
  redrawing?: "stdout" | "stderr" | null;
  target?: JobTarget;
  install?: InstallIntent;
  error?: string | null;
  /** Next step for the user when the job failed, from summarizeJobFailure. */
  errorHint?: string | null;
  /** JobFailureSummary kind, e.g. "not-set-up"; absent on older records. */
  failureKind?: string | null;
};

const HISTORY_STORAGE_KEY = "alphagsm.jobHistory";
export const MAX_HISTORY_SIZE = 50;
export const MAX_JOB_LINES = 1000;
export const MAX_JOB_PROGRESS = 250;
export const MAX_SAVED_FAILED_LINES = 50;
export const MAX_SAVED_LINE_LENGTH = 2000;
/** Longest saved progress message; progress keeps up to MAX_JOB_PROGRESS entries per job. */
export const MAX_SAVED_PROGRESS_MESSAGE_LENGTH = 500;
/** Saved output shares the desktop's 4 MiB device-state limit, so it has its own budget. */
const MAX_SAVED_OUTPUT_BYTES = 1024 * 1024;

function makeJobId(): string {
  return `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createJobRecord(
  command: string,
  options: { serverId?: string; serverName?: string; target?: JobTarget; install?: InstallIntent } = {},
): JobRecord {
  return {
    id: makeJobId(),
    command,
    serverId: options.serverId ?? null,
    serverName: options.serverName ?? null,
    startedAt: Date.now(),
    finishedAt: null,
    status: "running",
    exitCode: null,
    progress: [],
    rawLines: [],
    ...(options.install ? { install: { ...options.install } } : {}),
    ...(options.target ? { target: { ...options.target } } : {}),
  };
}

export function appendJobLine(
  job: JobRecord,
  line: string,
  source?: { stream: "stdout" | "stderr"; replace?: boolean },
): JobRecord {
  const progress = parseProgressLine(line);
  const redrawing = source?.replace ? source.stream : null;
  const kept = redrawing && job.redrawing === redrawing ? job.rawLines.slice(0, -1) : job.rawLines;
  return {
    ...job,
    redrawing,
    rawLines: [...kept, line].slice(-MAX_JOB_LINES),
    progress: progress ? [...job.progress, progress].slice(-MAX_JOB_PROGRESS) : job.progress,
  };
}

export function finalizeJobRecord(
  job: JobRecord,
  exitCode: number | null,
  cancelled = false,
): JobRecord {
  // A missing exit code means the process was interrupted, never that it succeeded.
  const status: JobStatus = cancelled ? "cancelled" : exitCode === 0 ? "completed" : "failed";
  return {
    ...job,
    status,
    exitCode,
    finishedAt: Date.now(),
  };
}

/**
 * Commands the desktop refuses to cancel: start and restart may launch a game server, and
 * stopping a restore part-way leaves a stopped server with partly restored files.
 * Must match `MirroredServerCommand::cancellable` in src-tauri/src/alphagsm/actions.rs (a test checks).
 */
export const UNCANCELLABLE_COMMANDS: ReadonlySet<string> = new Set(["start", "restart", "restore"]);

/** Whether the desktop can cancel this job: a running local server job that is safe to stop part-way. */
export function isCancellableJob(job: JobRecord): boolean {
  return (job.status === "running" || job.status === "queued")
    && job.target?.transport === "local"
    && job.serverId !== null
    && !UNCANCELLABLE_COMMANDS.has(job.command);
}

export function getLatestJobProgress(job: JobRecord): JobProgress | null {
  return job.progress[job.progress.length - 1] ?? null;
}

export function getOverallPercent(job: JobRecord): number | null {
  for (let i = job.progress.length - 1; i >= 0; i--) {
    const p = job.progress[i];
    if (p && typeof p.percent === "number") {
      return p.percent;
    }
  }

  return null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStoredProgress(value: unknown): value is JobProgress {
  if (!isObject(value)) return false;
  return typeof value.status === "string"
    && ["queued", "running", "completed", "failed"].includes(value.status)
    && typeof value.step === "string"
    && ["queued", "preparing", "downloading", "extracting", "applying", "verifying", "completed", "failed"].includes(value.step)
    && (value.percent === undefined || (typeof value.percent === "number" && Number.isFinite(value.percent)))
    && ["message", "startedAt", "updatedAt", "errorDetails"].every((key) => value[key] === undefined || typeof value[key] === "string");
}

export function readStoredJob(value: unknown): JobRecord | null {
  if (!isObject(value)
    || typeof value.id !== "string" || !value.id
    || typeof value.command !== "string"
    || typeof value.startedAt !== "number" || !Number.isFinite(value.startedAt)
    || !(value.finishedAt === null || (typeof value.finishedAt === "number" && Number.isFinite(value.finishedAt)))
    || !(value.exitCode === null || (typeof value.exitCode === "number" && Number.isFinite(value.exitCode)))
    || typeof value.status !== "string" || !["queued", "running", "completed", "failed", "cancelled"].includes(value.status)
    || !["serverId", "serverName"].every((key) => value[key] === null || typeof value[key] === "string")
    || !["error", "errorHint", "failureKind"].every((key) =>
      value[key] === undefined || value[key] === null || typeof value[key] === "string")) return null;

  const target = value.target;
  if (target !== undefined && (!isObject(target)
    || !(target.transport === "local" || (target.transport === "ssh"
      && typeof target.nodeId === "string"
      && (target.nodeName === undefined || typeof target.nodeName === "string"))))) return null;

  const install = value.install;
  if (install !== undefined && (!isObject(install)
    || typeof install.moduleId !== "string" || !install.moduleId
    || typeof install.runSetup !== "boolean"
    || (install.installDirectory !== undefined && typeof install.installDirectory !== "string"))) return null;

  // Older records may omit arrays. Present values must have the shape consumed by the registry and UI.
  const rawLines = value.rawLines ?? [];
  const progress = value.progress ?? [];
  if (!Array.isArray(rawLines) || !rawLines.every((line) => typeof line === "string")
    || !Array.isArray(progress) || !progress.every(isStoredProgress)) return null;

  return {
    ...value,
    rawLines: rawLines.slice(-MAX_JOB_LINES),
    progress: progress.slice(-MAX_JOB_PROGRESS),
  } as JobRecord;
}

/**
 * Load the persisted job history from localStorage.
 * Ignores malformed records independently so valid neighboring history survives.
 */
export function loadJobHistory(): JobRecord[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(readStoredJob).filter((job): job is JobRecord => job !== null).slice(0, MAX_HISTORY_SIZE);
  } catch {
    return [];
  }
}

/**
 * Persist the job history to localStorage.
 * Caps at MAX_HISTORY_SIZE and, to keep storage compact, keeps only the last lines of failed jobs' output,
 * newest jobs first until the output budget is spent.
 * Fails silently (private mode, quota exceeded, etc.).
 */
export function saveJobHistory(jobs: JobRecord[]): void {
  try {
    const encoder = new TextEncoder();
    let budget = MAX_SAVED_OUTPUT_BYTES;
    const toStore = jobs.slice(0, MAX_HISTORY_SIZE).map(({ redrawing: _redrawing, ...job }) => {
      let rawLines: string[] = [];
      if (job.status === "failed") {
        const tail = job.rawLines.slice(-MAX_SAVED_FAILED_LINES).map((line) => line.slice(0, MAX_SAVED_LINE_LENGTH));
        const size = encoder.encode(JSON.stringify(tail)).length;
        if (size <= budget) {
          budget -= size;
          rawLines = tail;
        }
      }
      const progress = job.progress.slice(-MAX_JOB_PROGRESS).map((entry) =>
        entry.message && entry.message.length > MAX_SAVED_PROGRESS_MESSAGE_LENGTH
          ? { ...entry, message: entry.message.slice(0, MAX_SAVED_PROGRESS_MESSAGE_LENGTH) }
          : entry);
      return { ...job, rawLines, progress };
    });
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(toStore));
    queueDeviceState();
  } catch {
    // Fail silently.
  }
}

const PENDING_STORAGE_KEY = "alphagsm.pendingJobs.v1";
export function loadPendingJobs(): JobRecord[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PENDING_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.map(readStoredJob).filter((job): job is JobRecord =>
      Boolean(job && (job.status === "running" || job.status === "queued") && job.target)
    ).slice(0, MAX_HISTORY_SIZE);
  } catch { return []; }
}
export function savePendingJobs(jobs: readonly JobRecord[]): void {
  try {
    localStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(jobs.map(({ redrawing: _redrawing, ...job }) => ({
      ...job, rawLines: [], progress: [],
    }))));
    queueDeviceState();
  } catch {
    throw new Error("Setup progress could not be saved. Free space in app storage, then retry.");
  }
}
