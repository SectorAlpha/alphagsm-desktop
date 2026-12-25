import { setupLocalServerStreaming } from "../setup/setupApi";
import { inspectLocalServerInstallation, type LocalServerInstallationReport } from "../setup/installationApi";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { listSshNodeServers, setupSshServerStreaming } from "../nodes/sshNodes";
import { serverHref, serverIdentity } from "../servers/serverTargets";
import { loadServerDisplayNames, saveServerDisplayName } from "../servers/serverNames";
import { GameSetupRequirements } from "../servers/GameSetupRequirements";
import type { GameSetupValues } from "../setup/gameRequirementsApi";
import { readSetupDraft, saveSetupDraft } from "../setup/setupDraft";
import { createJobRecord, type JobRecord, type JobTarget } from "./jobStore";
import { streamingJobRegistry } from "./streamingJobRegistry";
import { useJobStream } from "./useJobStream";
import { errorMessage } from "../../platform/errors";

type Registration = "unchecked" | "checking" | "registered" | "missing" | "error";

export function ActivityRecovery({ job, target, serverId, downloadOnly = false }: { job: JobRecord; target: JobTarget; serverId: string; downloadOnly?: boolean }) {
  const [registration, setRegistration] = useState<Registration>("unchecked");
  const [installation, setInstallation] = useState<LocalServerInstallationReport | null>(null);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [setupValues, setSetupValues] = useState<GameSetupValues>({});
  const [requirementsReady, setRequirementsReady] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const retryPending = useRef(false);
  const moduleId = installation?.moduleId ?? job.install?.moduleId;
  const installDirectory = job.install?.installDirectory;
  const needsAgreement = target.transport === "local" && ["minecraft.vanilla", "minecraft.paper", "minecraft.custom"].includes(moduleId ?? "");
  const { startJob } = useJobStream();

  async function check() {
    setRegistration("checking");
    setInstallation(null);
    setAccepted(false);
    setRequirementsReady(false);
    setSetupValues({});
    setError("");
    try {
      if (target.transport === "local") {
        const report = await inspectLocalServerInstallation(serverId, job.id, job.startedAt);
        const savedName = job.serverName?.trim();
        // Recovery may follow an app exit that lost the create-page listener.
        // Restore only the verified instance's missing preference.
        if (report.registration === "registered" && report.serverId === serverId && job.serverId === serverId &&
            job.target?.transport === "local" && (!job.install?.moduleId || report.moduleId === job.install.moduleId) &&
            savedName && savedName !== serverId && !loadServerDisplayNames()[serverIdentity(target, serverId)]) {
          saveServerDisplayName(target, serverId, savedName);
        }
        setInstallation(report);
        setRegistration(report.registration === "registered" ? "registered" : report.registration === "missing" ? "missing" : "error");
      } else {
        const registered = (await listSshNodeServers(target.nodeId)).some((server) => server.nodeId === target.nodeId && server.serverId === serverId);
        setRegistration(registered ? "registered" : "missing");
      }
    } catch (failure) {
      setRegistration("error");
      setError(errorMessage(failure, String(failure)));
    }
  }

  useEffect(() => {
    if (downloadOnly) void check();
  }, [downloadOnly, serverId, job.id]);

  async function retrySetup() {
    if (retryPending.current || registration !== "registered" || (needsAgreement && !accepted) ||
        (target.transport === "local" && (!installation || !requirementsReady || !moduleId || installation.operationStatus === "active" || installation.operationStatus === "unknown" || installation.payloadStatus === "installed" || (downloadOnly && installation.payloadStatus !== "missing")))) return;
    const busy = streamingJobRegistry.getSnapshot().activeJobs.some((entry) =>
      entry.serverId === serverId && (target.transport === "local"
        ? entry.target?.transport === "local" : entry.target?.transport === "ssh" && entry.target.nodeId === target.nodeId),
    );
    if (busy) return;
    const destination = target.transport === "local" ? "local" : `ssh:${target.nodeId}`;
    const draft = readSetupDraft(destination);
    retryPending.current = true;
    setRetrying(true);
    setError("");
    try {
      const values = Object.keys(setupValues).length
        ? { ...setupValues, ...(installDirectory && setupValues.directory ? { directory: installDirectory } : {}) }
        : undefined;
      const operationId = await startJob("setup", serverId, job.serverName ?? serverId,
        (id) => {
          if (target.transport === "ssh") return installDirectory !== undefined
            ? setupSshServerStreaming(id, target.nodeId, serverId, installDirectory)
            : setupSshServerStreaming(id, target.nodeId, serverId);
          if (installDirectory !== undefined) return setupLocalServerStreaming(id, serverId,
            needsAgreement ? accepted : undefined, values, downloadOnly || undefined, installDirectory);
          return downloadOnly ? setupLocalServerStreaming(id, serverId, needsAgreement ? accepted : undefined, values, true)
            : setupLocalServerStreaming(id, serverId, needsAgreement ? accepted : undefined, values);
        }, target,
        moduleId ? { moduleId, runSetup: true, ...(installDirectory !== undefined ? { installDirectory } : {}) }
          : job.install ? { ...job.install, runSetup: true } : undefined);
      if (!operationId || draft?.instanceId !== serverId || draft.moduleId !== moduleId) return;
      // Associate recovery with the new operation without replacing choices
      // made for another instance or a newer operation during acceptance.
      const current = readSetupDraft(destination);
      if (current?.instanceId === serverId && current.moduleId === moduleId && current.operationId === draft.operationId) {
        saveSetupDraft({ ...current, operationId, step: "download" });
      }
    } catch {
      setError("Setup could not be started. Check installation and try again.");
    } finally {
      retryPending.current = false;
      setRetrying(false);
    }
  }

  const canRetry = registration === "registered" && (target.transport !== "local" || Boolean(installation &&
    installation.operationStatus !== "active" && installation.operationStatus !== "unknown" && installation.payloadStatus !== "installed" && (!downloadOnly || installation.payloadStatus === "missing")));
  const canOpen = installation?.registration === "registered" && installation.payloadStatus === "installed" && installation.operationStatus !== "active";

  if (downloadOnly && canOpen) return null;

  const controls = (
    <div className="activity-recovery">
      {canRetry && target.transport === "local" && moduleId && <GameSetupRequirements moduleId={moduleId} enabled disabled={retrying} hideOptionalDirectory={installDirectory !== undefined} onChange={setSetupValues} onReady={setRequirementsReady} />}
      {canRetry && needsAgreement && <label><input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />
        I have read and accept the <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">Minecraft EULA</a>.</label>}
      {canOpen && <Link className="activity-open" to={serverHref(target, serverId)}>{installation.runtimeStatus === "unknown" ? "Check connection" : "Open server"}</Link>}
      {canRetry ? (
        <button className="action-button" type="button" disabled={retrying || (needsAgreement && !accepted) || (target.transport === "local" && (!requirementsReady || !moduleId))} onClick={() => void retrySetup()}>{retrying ? "Starting setup…" : downloadOnly ? "Download server files" : "Retry setup"}</button>
      ) : (
        <button className="action-button action-button-secondary" type="button" disabled={registration === "checking"} onClick={() => void check()}>
          {registration === "unchecked" ? downloadOnly ? "Download server files" : target.transport === "local" ? "Check installation" : "Check registration" : registration === "checking" ? "Checking…" : "Check again"}
        </button>
      )}
      {installation && <span role="status">{installation.message}</span>}
      {!installation && registration === "missing" && <span role="status">Registration was not found on this machine.</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
  return downloadOnly && canRetry ? <section className="panel page-stack" aria-label="Server installation">
    <h3>Download server files</h3>
    <p className="panel-copy">Download the missing game files for this registered instance.</p>
    {controls}
  </section> : controls;
}

/** Reopens setup from the registered instance; no Activity record is required. */
export function RegisteredServerDownload({ serverId, moduleId, serverName }: { serverId: string; moduleId?: string | null; serverName?: string }) {
  const job = useMemo(() => ({ ...createJobRecord("setup", { serverId, serverName, target: {transport:"local"}, ...(moduleId ? {install:{moduleId, runSetup:true}} : {}) }), id:"installation-check", startedAt:0 }), [serverId, moduleId, serverName]);
  return <ActivityRecovery key={serverId} job={job} target={{transport:"local"}} serverId={serverId} downloadOnly />;
}
