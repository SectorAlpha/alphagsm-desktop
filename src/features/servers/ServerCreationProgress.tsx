import { Link } from "react-router-dom";
import { activityAnchor } from "../jobs/activityPresentation";
import { JobTimeline } from "../../components/JobTimeline";
import type { JobRecord } from "../jobs/jobStore";
import { serverHref, type ServerTarget } from "./serverTargets";
import type { ServerBannerStyle } from "./serverVisuals";

export type ServerCreationSubmission = {
  target: ServerTarget;
  nodeName?: string;
  serverId: string;
  moduleId: string;
  runSetup: boolean;
  bannerStyle: ServerBannerStyle;
  displayName?: string;
  eulaAccepted?: boolean;
  installDirectory?: string;
};

export function ServerCreationProgress({
  job,
  submission,
  partialServer,
  canRetry,
  onRetry,
  scenarioName,
  inventoryMessage,
}: {
  job: JobRecord;
  submission: ServerCreationSubmission;
  partialServer: boolean;
  canRetry: boolean;
  onRetry: () => Promise<void>;
  scenarioName?: string;
  inventoryMessage: string;
}) {
  return (
    <section className="command-output-panel" aria-label="Create progress">
      <h3>{submission.runSetup || job.command === "setup" ? "Installation progress" : "Registration progress"}</h3>
      {submission.installDirectory && <output className="command-preview" aria-label="Installation folder for this server">{submission.installDirectory}</output>}
      {job.status === "completed" && job.command !== "start" && <p role="status">{submission.runSetup ? "Server files installed. Start the server to check its running state." : "Server registered. Download its files before starting."}</p>}
      {job.status === "cancelled" && <p role="status">{partialServer ? "Setup cancelled. Retry setup to finish installing the server files." : "Setup cancelled."}</p>}
      <JobTimeline jobs={[job]} />
      <Link className="games-back" to={`/jobs${scenarioName ? `?scenario=${encodeURIComponent(scenarioName)}` : ""}#${activityAnchor(job)}`}>
        View in activity
      </Link>
      {job.status === "completed" || partialServer ? (
        <div className="button-row">
          <Link
            className="action-button action-button-secondary"
            to={serverHref(
              submission.target,
              submission.serverId,
              scenarioName,
            )}
          >
            Open server
          </Link>
          {job.status === "completed" && submission.runSetup && job.command !== "start" && submission.target.transport === "local" ? (
            <Link className="action-button" to={serverHref(submission.target, submission.serverId, scenarioName)}>Start &amp; join</Link>
          ) : null}
          {job.status === "completed" && job.command === "start" ? <p role="status">Start requested. Open the server to verify it is running and check its connection address.</p> : null}
          {partialServer ? (
            <button
              type="button"
              className="action-button"
              disabled={!canRetry}
              onClick={() => void onRetry()}
            >
              Retry setup
            </button>
          ) : null}
        </div>
      ) : null}
      {(job.status === "failed" || job.status === "cancelled") && !partialServer ? (
        <p className="panel-copy">{inventoryMessage}</p>
      ) : null}
    </section>
  );
}
