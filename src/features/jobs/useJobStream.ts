import { useCallback, useState, useSyncExternalStore } from "react";
import { runLocalServerJobStreaming, createLocalServerStreaming } from "../local/api";
import type { InstallIntent, JobRecord, JobTarget } from "./jobStore";
import { streamingJobRegistry, type InvokeStreamingJob } from "./streamingJobRegistry";

export type JobStreamState = {
  job: JobRecord | null;
  isRunning: boolean;
  error: string | null;
};

/** Shared active jobs and persisted terminal history, independent of any operation page. */
export function useSharedJobs() {
  const snapshot = useSyncExternalStore(streamingJobRegistry.subscribe, streamingJobRegistry.getSnapshot);
  return {
    ...snapshot,
    addHistoryJob: streamingJobRegistry.addHistoryJob,
    clearHistory: streamingJobRegistry.clearHistory,
  };
}

/** A view of this hook's selected job. Unmounting never cancels native collection. */
export function useJobStream() {
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const snapshot = useSyncExternalStore(streamingJobRegistry.subscribe, streamingJobRegistry.getSnapshot);
  const job = snapshot.jobs.find((entry) => entry.id === selectedJobId) ?? null;
  const state: JobStreamState = {
    job,
    isRunning: job?.status === "running" || job?.status === "queued",
    error: job?.error ?? null,
  };

  const selectJob = useCallback((jobId: string) => setSelectedJobId(jobId), []);
  const cleanup = useCallback(() => { setSelectedJobId(null); }, []);
  const startJob = useCallback((
    command: string,
    serverId: string | null,
    serverName: string | undefined,
    invokeFn: InvokeStreamingJob,
    target?: JobTarget,
    install?: InstallIntent,
  ): Promise<string | null> => {
    const started = streamingJobRegistry.startJob(command, serverId, serverName, invokeFn, target, install);
    if (!started) return Promise.resolve(null);
    setSelectedJobId(started.jobId);
    return started.completion;
  }, []);

  const startServerJob = useCallback(
    (serverId: string, command: string, serverName?: string, archive?: string) =>
      startJob(command, serverId, serverName, (jobId) =>
        archive === undefined ? runLocalServerJobStreaming(jobId, serverId, command) : runLocalServerJobStreaming(jobId, serverId, command, archive), { transport: "local" }),
    [startJob],
  );
  const startCreateJob = useCallback(
    (serverId: string, moduleId: string, runSetup: boolean, serverName?: string, eulaAccepted?: boolean, setupValues?: import("../setup/gameRequirementsApi").GameSetupValues, installDirectory?: string) =>
      startJob("create", serverId, serverName, (jobId) =>
        installDirectory !== undefined
          ? createLocalServerStreaming(jobId, serverId, moduleId, runSetup, eulaAccepted, setupValues, installDirectory)
          : setupValues !== undefined
          ? createLocalServerStreaming(jobId, serverId, moduleId, runSetup, eulaAccepted, setupValues)
          : eulaAccepted === undefined
          ? createLocalServerStreaming(jobId, serverId, moduleId, runSetup)
          : createLocalServerStreaming(jobId, serverId, moduleId, runSetup, eulaAccepted), { transport: "local" }, { moduleId, runSetup, ...(installDirectory !== undefined ? { installDirectory } : {}) }),
    [startJob],
  );
  const cancel = useCallback((jobId: string) => streamingJobRegistry.cancelJob(jobId), []);
  return { state, startJob, startServerJob, startCreateJob, selectJob, cleanup, cancel };
}
