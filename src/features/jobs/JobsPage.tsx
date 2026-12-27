import { Download } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { JobTimeline } from "../../components/JobTimeline";
import { isTauriRuntime } from "../../platform/runtime";
import { useScreenshotScenario } from "../demo/scenarios";
import { serverHref, serverIdentity } from "../servers/serverTargets";
import { ActivityRecovery } from "./ActivityRecovery";
import { appendJobLine, createJobRecord, finalizeJobRecord, type JobRecord } from "./jobStore";
import { useSharedJobs } from "./useJobStream";
import "./activity.css";

function previewJob() {
  const job = createJobRecord("Preview update", { serverName: "Demo Server" });
  return finalizeJobRecord(appendJobLine(job, "Verified server files"), 0);
}

function installTarget(job: JobRecord) {
  if (!job.target || !job.serverId || (job.command !== "create" && job.command !== "setup")) return null;
  return serverIdentity(job.target, job.serverId);
}

export function JobsPage() {
  const { activeJobs, history, addHistoryJob, clearHistory } = useSharedJobs();
  const scenario = useScreenshotScenario();
  const search = scenario ? `?scenario=${encodeURIComponent(scenario.name)}` : "";
  const { hash } = useLocation();
  const entries = [...activeJobs, ...history];
  const anyJobs = entries.length > 0;
  const latestInstall = new Map<string, string>();
  for (const job of entries) {
    const target = installTarget(job);
    if (target && !latestInstall.has(target)) latestInstall.set(target, job.id);
  }
  const failed: JobRecord[] = [];
  const finished: JobRecord[] = [];
  for (const job of history) {
    const key = installTarget(job);
    if (job.status === "failed" && (!key || latestInstall.get(key) === job.id)) failed.push(job);
    else finished.push(job);
  }
  const busyTargets = new Set(activeJobs.flatMap((job) =>
    job.target && job.serverId ? [serverIdentity(job.target, job.serverId)] : [],
  ));
  function actions(job: JobRecord) {
    if (job.command === "prepare-computer") {
      return <Link className="activity-open" to={`/setup${search}`}>{job.status === "completed" ? "Continue setup" : "Check computer setup"}</Link>;
    }
    if (!job.target || !job.serverId) return null;
    if (job.status === "completed" && job.command === "create" && job.install?.runSetup === false && job.target.transport === "local" && !scenario && isTauriRuntime()) {
      return <ActivityRecovery job={job} target={job.target} serverId={job.serverId} downloadOnly />;
    }
    if (job.status === "completed") {
      return <Link className="activity-open" to={serverHref(job.target, job.serverId, scenario?.name)}>Open server</Link>;
    }
    const key = installTarget(job);
    const attemptedSetup = job.command === "setup" || job.install?.runSetup === true;
    // A cancelled install can leave a registered, partly installed server just like a failed one.
    if (!scenario && isTauriRuntime() && (job.status === "failed" || job.status === "cancelled") &&
        attemptedSetup && key && !busyTargets.has(key) && latestInstall.get(key) === job.id) {
      return <ActivityRecovery job={job} target={job.target} serverId={job.serverId} />;
    }
    return null;
  }
  const groups = [
    { title: "In progress", jobs: activeJobs },
    { title: "Failed operations", jobs: failed },
    { title: "History", jobs: finished },
  ];
  return (
    <div className="activity-page">
      <header className="activity-page-heading">
        <div>
          <h2>Downloads &amp; Activity</h2>
          <p className="panel-copy">Live operations and saved job history on this device.</p>
        </div>
        <Link className="action-button action-button-secondary" to={`/servers${search}`}>Choose a server</Link>
      </header>
      {groups.filter((group) => group.jobs.length > 0).map(({ title, jobs }) => (
        <section key={title} className="activity-group" aria-label={title}>
          <h3>{title} <span className="activity-count">{jobs.length}</span></h3>
          <JobTimeline jobs={jobs} renderActions={actions} selectedAnchor={hash.slice(1)} />
        </section>
      ))}
      {!anyJobs && (
        <section className="activity-empty" aria-label="No activity">
          <Download className="activity-empty-icon" aria-hidden="true" size={28} />
          <h3>No active or recent jobs.</h3>
          <p>Downloads, setup progress and results appear here when you run a server operation.</p>
          <Link className="action-button" to={`/games${search}`}>Browse games</Link>
        </section>
      )}
      <div className="activity-management">
        {!isTauriRuntime() && <button className="activity-text-button" onClick={() => addHistoryJob(previewJob())} type="button">Add Preview Job</button>}
        {history.length > 0 && <button className="activity-text-button" onClick={clearHistory} type="button">Clear History</button>}
      </div>
    </div>
  );
}
