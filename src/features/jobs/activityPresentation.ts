import { getLatestJobProgress, type JobRecord } from "./jobStore";

export function jobPhaseLabel(job: JobRecord): string {
  if (job.command === "prepare-computer" && job.status === "completed") return "Computer prepared";
  if (job.command === "prepare-computer" && job.status === "failed") return "Preparation needs attention";
  if (job.status === "completed" && job.install) return job.install.runSetup ? "Setup complete" : "Registered";
  if (job.status === "failed" && job.install) return job.install.runSetup ? "Install failed" : "Registration failed";
  if (job.status === "running") {
    const step = getLatestJobProgress(job)?.step;
    if (step && step !== "completed" && step !== "failed") return capitalize(step);
    if (job.install) return job.install.runSetup ? "Installing" : "Registering";
  }
  return capitalize(job.status);
}

function capitalize(label: string) {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function currentJobPercent(job: JobRecord) {
  const percent = getLatestJobProgress(job)?.percent;
  return typeof percent === "number" && percent >= 0 && percent <= 100 ? percent : null;
}

export function activityAnchor(job: JobRecord) {
  return `activity-${job.id}`;
}
