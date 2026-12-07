import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import { saveServerDisplayName } from "./serverNames";
import type { ServerTarget } from "./serverTargets";
/** Follow native completion even if the review page has been closed. */
export function trackCreatedServerName(jobId: string, target: ServerTarget, serverId: string, name: string) {
  let settled = false;
  let unsubscribe = () => {};
  const inspect = () => {
    if (settled) return;
    const job = streamingJobRegistry.getSnapshot().jobs.find((entry) => entry.id === jobId);
    if (!job || job.status === "running" || job.status === "queued") return;
    settled = true;
    unsubscribe();
    if (job.status === "completed") saveServerDisplayName(target, serverId, name);
  };
  unsubscribe = streamingJobRegistry.subscribe(inspect);
  inspect();
}
