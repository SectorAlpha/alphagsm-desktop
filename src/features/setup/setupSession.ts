import { useSharedJobs } from "../jobs/useJobStream";
import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import { setupLocalAlphaGsmStreaming } from "./setupApi";

export function useSetupSession() {
  const { jobs } = useSharedJobs();
  const job = jobs.find((entry) => entry.command === "prepare-computer" && entry.target?.transport === "local");
  return {
    status: job?.status === "running" || job?.status === "queued" ? "installing" as const
      : job?.status === "completed" ? "finished" as const : job ? "failed" as const : "idle" as const,
    details: job?.rawLines.join("\n") || job?.error || "",
    job,
  };
}

export async function setUpComputer() {
  const active = streamingJobRegistry.getSnapshot().activeJobs.find((job) => job.command === "prepare-computer");
  if (active) return active.id;
  const started = streamingJobRegistry.startJob("prepare-computer", null, "This computer",
    setupLocalAlphaGsmStreaming, { transport: "local" });
  return started?.completion ?? null;
}
