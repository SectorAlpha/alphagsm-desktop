import { useState, type ReactNode } from "react";
import { activityAnchor, currentJobPercent, jobPhaseLabel } from "../features/jobs/activityPresentation";
import type { JobRecord } from "../features/jobs/jobStore";
import { getLatestJobProgress, isCancellableJob } from "../features/jobs/jobStore";
import { streamingJobRegistry } from "../features/jobs/streamingJobRegistry";
import { errorMessage } from "../platform/errors";

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return secs > 0 ? `${minutes}m ${secs}s` : `${minutes}m`;
}

type JobTimelineProps = {
  jobs: readonly JobRecord[];
  renderActions?: (job: JobRecord) => ReactNode;
  selectedAnchor?: string;
  /** Stops a running job. Defaults to the shared job registry. */
  onCancel?: (jobId: string) => Promise<void>;
};

export function JobTimeline({ jobs, renderActions, selectedAnchor, onCancel = streamingJobRegistry.cancelJob }: JobTimelineProps) {
  if (jobs.length === 0) {
    return (
      <p className="panel-copy">No active or recent jobs.</p>
    );
  }

  return (
    <div className="job-timeline" role="list" aria-label="Job timeline">
      {jobs.map((job) => (
        <JobTimelineEntry key={job.id} job={job} actions={renderActions?.(job)} selectedAnchor={selectedAnchor} onCancel={onCancel} />
      ))}
    </div>
  );
}

function JobTimelineEntry({ job, actions, selectedAnchor, onCancel }: {
  job: JobRecord; actions?: ReactNode; selectedAnchor?: string; onCancel: (jobId: string) => Promise<void>;
}) {
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const latestProgress = getLatestJobProgress(job);
  const overallPercent = currentJobPercent(job);
  const statusClass =
    job.status === "completed"
      ? "job-entry-completed"
      : job.status === "failed"
        ? "job-entry-failed"
        : job.status === "cancelled"
          ? "job-entry-cancelled"
          : "job-entry-running";

  const phaseLabel = jobPhaseLabel(job);
  const anchor = activityAnchor(job);
  const failed = job.status === "failed";
  const active = job.status === "running" || job.status === "queued";
  const cancellable = isCancellableJob(job);
  async function cancel() {
    setCancelling(true);
    setCancelError(null);
    try {
      await onCancel(job.id);
    } catch (error) {
      setCancelError(errorMessage(error, "The job could not be cancelled."));
      setCancelling(false);
    }
  }
  const operation = job.command === "create" && job.install
    ? job.install.runSetup ? "Install server" : "Register server"
    : job.command;

  const startTime = new Date(job.startedAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const duration =
    job.finishedAt != null ? formatDuration(job.finishedAt - job.startedAt) : null;

  return (
    <div className={`job-entry ${statusClass}`} role="listitem" id={selectedAnchor !== undefined ? anchor : undefined}>
      <div className="job-entry-header">
        <span className="job-entry-command">{operation}</span>
        {job.serverName ? (
          <span className="job-entry-server">{job.serverName}</span>
        ) : null}
        <span className="job-entry-phase" aria-live={active ? "polite" : undefined}>{phaseLabel}</span>
        {active && overallPercent !== null && <span className="job-entry-percent">{overallPercent}%</span>}
      </div>
      <p className="job-entry-meta">
        <time>{new Date(job.startedAt).toLocaleDateString(undefined, {month: "short", day: "numeric"})} · {startTime}</time>
        {duration ? ` · ${duration}` : null}
        {job.serverId && job.serverId !== job.serverName ? (
          <> · <span style={{ fontFamily: "'Cascadia Code', 'Fira Code', monospace" }}>{job.serverId}</span></>
        ) : null}
        {job.install && <> · {job.install.moduleId}</>}
        {job.target?.transport === "local" && <> · This machine</>}
        {job.target?.transport === "ssh" ? (
          <> · SSH: {job.target.nodeName ? `${job.target.nodeName} (${job.target.nodeId})` : job.target.nodeId}</>
        ) : null}
      </p>

      {active ? (
        <div
          className="job-progress-bar"
          role="progressbar"
          aria-label="Job progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={overallPercent ?? undefined}
          aria-valuetext={overallPercent === null ? phaseLabel : `${overallPercent}%`}
        >
          <div
            className={`job-progress-fill${overallPercent === null ? " job-progress-fill-indeterminate" : ""}`}
            style={overallPercent === null ? undefined : { width: `${overallPercent}%` }}
          />
        </div>
      ) : null}

      {failed ? (
        <>
          <p className="job-entry-error" role="alert">
            {job.error || (job.rawLines.length > 0
              ? "This job failed. Check the job output below."
              : "This job failed. Its output wasn't saved.")}
          </p>
          {job.errorHint ? <p className="job-entry-hint">{job.errorHint}</p> : null}
        </>
      ) : (
        <>
          {latestProgress?.message ? (
            <p className="job-entry-message">{latestProgress.message}</p>
          ) : null}
          {job.error && job.error !== latestProgress?.message ? (
            <p className="job-entry-message" role="alert">{job.error}</p>
          ) : null}
        </>
      )}
      {cancellable ? (
        <div className="button-row">
          <button className="action-button action-button-secondary" type="button" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? "Cancelling…" : "Cancel"}
          </button>
        </div>
      ) : null}
      {active && cancelError ? <p className="job-entry-error" role="alert">{cancelError}</p> : null}
      {job.rawLines.length > 0 ? (
        <details open={failed || selectedAnchor === anchor || undefined}>
          <summary>Job output</summary>
          <pre className="command-output-block" style={{ maxHeight: "20rem", overflow: "auto" }}>
            {job.rawLines.join("\n")}
          </pre>
        </details>
      ) : null}
      {actions}
    </div>
  );
}
