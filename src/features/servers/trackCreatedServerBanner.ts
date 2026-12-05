import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import { serverIdentity, type ServerTarget } from "./serverTargets";
import {
  loadServerBannerOverrides,
  persistServerBannerOverrides,
  type ServerBannerStyle,
} from "./serverVisuals";

/** Keep the submitted visual choice attached to its job even when its form unmounts. */
export function trackCreatedServerBanner(
  jobId: string,
  target: ServerTarget,
  serverId: string,
  style: ServerBannerStyle,
): void {
  const identity = serverIdentity(target, serverId);
  let settled = false;
  let unsubscribe = () => {};
  const inspect = () => {
    if (settled) return;
    const job = streamingJobRegistry
      .getSnapshot()
      .jobs.find((entry) => entry.id === jobId);
    if (!job || job.status === "running" || job.status === "queued") return;
    settled = true;
    unsubscribe();
    if (job.status === "completed") {
      try {
        persistServerBannerOverrides({
          ...loadServerBannerOverrides(),
          [identity]: { kind: "preset", style },
        });
      } catch {
        // A visual preference must never interrupt shared native job delivery.
      }
    }
  };
  unsubscribe = streamingJobRegistry.subscribe(inspect);
  // Native acceptance may arrive after the terminal event.
  inspect();
}
