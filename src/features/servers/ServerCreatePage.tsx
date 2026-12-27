import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { isTauriRuntime } from "../../platform/runtime";
import { useJobStream, useSharedJobs } from "../jobs/useJobStream";
import {
  createSshServerStreaming,
  setupSshServerStreaming,
} from "../nodes/sshNodes";
import { inspectLocalSetup } from "../local/api";
import type { GameSetupValues } from "../setup/gameRequirementsApi";
import { GameSetupRequirements } from "./GameSetupRequirements";
import { TerrariaWindowsRequirement, WindowsTerrariaSetup } from "../setup/WindowsTerrariaSetup";
import { setupLocalServerStreaming } from "../setup/setupApi";
import { GuidedSetupSteps } from "../setup/GuidedSetupSteps";
import { allocateInstanceId, clearSetupDraft, readSetupDraft, resolveHostModule, saveSetupDraft, type SetupDraft } from "../setup/setupDraft";
import { canDownloadLocally, hasLocalCatalog, needsLocalDocker } from "../local/downloadReadiness";
import { CatalogDestination, DestinationSelect, type CatalogPageProps } from "./CatalogDestination";
import { browserGames, gameCatalogHref, setupForGameHref } from "./gameCatalog";
import { InstallGameHeading } from "./InstallGameHeading";
import { InstallationFolderSettings, type InstallationFolderChoice } from "./InstallationFolderSettings";
import { validInstallationFolder } from "./installationFolders";
import "./games.css";
import { useCreationCatalog } from "./useCreationCatalog";
import {
  ServerCreationProgress,
  type ServerCreationSubmission,
} from "./ServerCreationProgress";
import { GameModulePicker } from "./GameModulePicker";
import { saveServerDisplayName } from "./serverNames";
import { trackCreatedServerName } from "./trackCreatedServerName";
import { trackCreatedServerBanner } from "./trackCreatedServerBanner";
import {
  serverBannerStyleOptions,
  type ServerBannerStyle,
} from "./serverVisuals";
import { errorMessage } from "../../platform/errors";

export function ServerCreatePage() {
  return <CatalogDestination page={ServerCreateForm} />;
}

function ServerCreateForm(props: CatalogPageProps) {
  const [params] = useSearchParams();
  const [revision, reset] = useState(0);
  return <ServerCreateJourney key={`${props.destination}:${params.get("module") ?? ""}:${revision}`}
    {...props} onNew={() => { clearSetupDraft(props.destination); reset((value) => value + 1); }} />;
}

function ServerCreateJourney({
  destination,
  onDestination,
  fleet,
  scenario,
  local,
  onNew,
}: CatalogPageProps & { onNew: () => void }) {
  const [params] = useSearchParams();
  const requestedModule = params.get("module");
  const ssh = destination.startsWith("ssh:");
  const nodeId = ssh ? destination.slice(4) : "";
  const node = fleet.nodes.find((entry) => entry.id === nodeId);
  const native = isTauriRuntime() && !scenario;
  const localReady = local?.status === "ready" && hasLocalCatalog(local.environment);
  const missingDocker = !ssh && localReady && needsLocalDocker(local?.environment);
  const [draft, setDraft] = useState<SetupDraft | null>(() => readSetupDraft(destination));
  const draftId = draft?.destination === destination ? draft.instanceId : null;
  const [desiredName, setDesiredName] = useState(draft?.desiredName ?? "");
  const [checking, setChecking] = useState(false);
  const registered = ssh
    ? fleet.inventoryByNode[nodeId]?.servers.map((entry) => entry.serverId)
    : local?.environment?.servers.map((entry) => entry.id);
  const baseId = requestedModule?.replace(/[^A-Za-z0-9._-]/g, "-") ?? "";
  let proposedId = baseId;
  for (let copy = 2; baseId && registered?.includes(proposedId); copy++) proposedId = `${baseId}-${copy}`;
  const serverId = draftId ?? proposedId;
  const [searchText, setSearchText] = useState("");
  const [bannerStyle, setBannerStyle] = useState<ServerBannerStyle>("default");
  const [runSetup, setRunSetup] = useState(true);
  const [acceptedAgreementScope, setAcceptedAgreementScope] = useState<string | null>(null);
  const [setupValues, setSetupValues] = useState<GameSetupValues>({});
  const [requirementsReady, setRequirementsReady] = useState(false);
  const [folderChoice, setFolderChoice] = useState<InstallationFolderChoice>({ ready: false });
  const { catalog, modules, moduleId, setModuleId, ready, retry } = useCreationCatalog(
    {
      destination,
      nodeId,
      hasNode: Boolean(node),
      native,
      scenario,
      localReady: Boolean(localReady),
      ssh,
    },
  );
  const resolvedModule = resolveHostModule(modules, requestedModule ?? moduleId);
  const selectedModule = resolvedModule?.supported ? resolvedModule : undefined;
  const agreementScope = JSON.stringify([destination, selectedModule?.id ?? null]);
  const eulaAccepted = acceptedAgreementScope === agreementScope;
  useEffect(() => { setAcceptedAgreementScope(null); }, [agreementScope]);
  const requiresMinecraftTerms = !ssh && ["minecraft.vanilla", "minecraft.paper", "minecraft.custom"].includes(selectedModule?.id ?? "");
  const termsReady = !runSetup || !requiresMinecraftTerms || eulaAccepted;
  const gameSetupReady = ssh || !runSetup || requirementsReady;
  const [submission, setSubmission] = useState<ServerCreationSubmission | null>(
    null,
  );
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const finishedJobRef = useRef<string | null>(null);
  const { state, startJob, startCreateJob, selectJob } = useJobStream();
  useEffect(() => {
    if (state.job?.status === "failed") setAcceptedAgreementScope(null);
  }, [state.job?.id, state.job?.status]);
  const { activeJobs, jobs } = useSharedJobs();
  const busy = state.isRunning || checking;
  // Only while the banner is showing the job's own reason; form validation messages have no job hint.
  const failureHint = state.job?.status === "failed" && submissionError === state.job.error ? state.job.errorHint : null;
  const gameChoiceLocked = Boolean(draft?.operationId || (submission && state.job));
  const available = ssh ? Boolean(node) : localReady;
  const canSubmitOperation = available && (ssh || !runSetup || canDownloadLocally(local?.environment));
  const submittedTarget =
    submission?.target.transport === "ssh" ? submission.target : null;
  const submittedNode = submittedTarget
    ? fleet.nodes.find((entry) => entry.id === submittedTarget.nodeId)
    : null;
  const submittedInventory = submittedTarget
    ? fleet.inventoryByNode[submittedTarget.nodeId]
    : null;
  const partialServer = Boolean(submission && (state.job?.status === "failed" || state.job?.status === "cancelled") && ["create", "setup"].includes(state.job.command) && (
    submission.target.transport === "local"
      ? local?.environment?.servers.some((entry) => entry.id === submission.serverId)
      : submittedInventory && !submittedInventory.loading && !submittedInventory.error && submittedInventory.servers.some((entry) => entry.serverId === submission.serverId)
  ));
  const recoveryFolderReady = Boolean(submission?.installDirectory && validInstallationFolder(submission.installDirectory, submission.target.transport === "ssh", false));
  const inventoryMessage =
    !submittedInventory || submittedInventory.loading
      ? "Refreshing machine inventory to check for a partially registered server."
      : submittedInventory.error
        ? `Could not refresh machine inventory: ${submittedInventory.error}. Retry the connection from Nodes.`
        : "No registered server was found in the refreshed machine inventory.";
  const matchingActive = activeJobs.find(
    (job) =>
      job.serverId === serverId.trim() &&
      (ssh
        ? job.target?.transport === "ssh" && job.target.nodeId === nodeId
        : !job.target || job.target.transport === "local"),
  );

  useEffect(() => {
    const saved = readSetupDraft(destination);
    setDraft(saved);
    setDesiredName(saved?.desiredName ?? "");
  }, [destination, requestedModule]);

  useEffect(() => {
    if (scenario || !native) return;
    const selected = selectedModule?.id ?? requestedModule ?? moduleId;
    if (!selected) return;
    const current = readSetupDraft(destination);
    // Wait for the machine catalog before deciding that a saved canonical ID
    // differs from a deep-linked alias. An interrupted instance must keep its ID.
    if (current && !ready && current.moduleId !== selected) return;
    // A host-reported alias resolving to the saved module is the same journey.
    const sameGame = current && (current.moduleId === selected || resolveHostModule(modules, current.moduleId)?.id === selected);
    const next = saveSetupDraft({ destination, moduleId: selected,
      desiredName: desiredName || (sameGame ? current.desiredName : ""),
      instanceId: sameGame && current.instanceId ? current.instanceId : allocateInstanceId(desiredName || selected, registered),
      step: localReady || ssh ? "download" : "prepare",
      ...(sameGame && current.operationId ? { operationId: current.operationId } : {}),
      ...(sameGame && current.installDirectory !== undefined ? { installDirectory: current.installDirectory } : {}) });
    setDraft(next);
  }, [destination, selectedModule?.id, requestedModule, moduleId, desiredName, native, scenario, localReady, ssh, ready]);

  useEffect(() => {
    if (!draft?.operationId || submission) return;
    const previous = jobs.find((job) => job.id === draft.operationId);
    if (!previous || previous.serverId !== draft.instanceId || (!previous.install && previous.command !== "start") ||
      (ssh ? previous.target?.transport !== "ssh" || previous.target.nodeId !== nodeId : previous.target?.transport === "ssh")) return;
    const jobFolder = previous.install?.installDirectory;
    const draftFolder = draft.installDirectory;
    const installDirectory = jobFolder && draftFolder && jobFolder !== draftFolder ? undefined : jobFolder ?? draftFolder;
    setSubmission({ target: ssh ? { transport: "ssh", nodeId } : { transport: "local" }, nodeName: node?.name,
      serverId: draft.instanceId, moduleId: previous.install?.moduleId ?? draft.moduleId, runSetup: previous.install?.runSetup ?? true, bannerStyle: "default", displayName: draft.desiredName, installDirectory });
    selectJob(previous.id);
  }, [draft?.operationId, jobs, submission, selectJob, ssh, nodeId]);

  useEffect(() => {
    if (!submission || !state.job) return;
    const current = readSetupDraft(destination);
    if (current && current.instanceId === submission.serverId && (current.operationId !== state.job.id || (state.job.status === "completed" && current.step !== "join")))
      setDraft(saveSetupDraft({ ...current, operationId: state.job.id, step: state.job.status === "completed" ? "join" : "download" }));
  }, [state.job?.id, state.job?.status, submission, destination]);

  useEffect(() => {
    const job = state.job;
    if (
      !submission ||
      !job ||
      job.status === "running" ||
      job.status === "queued" ||
      finishedJobRef.current === job.id
    )
      return;
    finishedJobRef.current = job.id;
    submittingRef.current = false;
    // Cancelled is the user's choice, not a failure: the progress panel says so neutrally.
    if (job.status === "completed" || job.status === "cancelled") {
      setSubmissionError(null);
    } else
      setSubmissionError(
        job.error ||
          "Setup failed. Check the job output for details.",
      );
    // useSshFleet owns SSH terminal refreshes, including failures and jobs finished after navigation.
    if (submission.target.transport === "local") void local?.refresh();
  }, [state.job, submission, local?.refresh]);

  useEffect(() => {
    if (submission && partialServer && submission.displayName) saveServerDisplayName(submission.target, submission.serverId, submission.displayName);
  }, [partialServer, submission]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || busy) return;
    if (!native || !canSubmitOperation || !ready || !termsReady || !gameSetupReady || !folderChoice.ready) return;
    const installDirectory = setupValues.directory || folderChoice.effectiveDirectory;
    if (!installDirectory || !validInstallationFolder(installDirectory, ssh, false)) return;
    if (!selectedModule) {
      setSubmissionError(
        "Choose an available game.",
      );
      return;
    }
    const id = serverId.trim();
    if (!id) {
      setSubmissionError("Enter a server name.");
      return;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(id)) {
      setSubmissionError(
        "Use letters, numbers, periods, underscores, or hyphens in the server name.",
      );
      return;
    }
    const inventory = ssh ? fleet.inventoryByNode[nodeId] : null;
    if (ssh && (!inventory || inventory.loading || inventory.error)) {
      setSubmissionError(
        "Refresh this machine's server inventory before creating a server.",
      );
      return;
    }
    if (
      ssh
        ? inventory?.servers.some((entry) => entry.serverId === id)
        : local?.environment?.servers.some((entry) => entry.id === id)
    ) {
      setSubmissionError(
        "This server name already exists on the selected computer. Choose another name or open the existing server.",
      );
      return;
    }
    if (matchingActive) {
      setSubmissionError(
        "A job is already running for this server on the selected machine.",
      );
      return;
    }
    const captured: ServerCreationSubmission = {
      target: ssh ? { transport: "ssh", nodeId } : { transport: "local" },
      nodeName: node?.name,
      serverId: id,
      moduleId: selectedModule.id,
      runSetup,
      bannerStyle,
      displayName: desiredName.trim() || id,
      eulaAccepted: requiresMinecraftTerms && eulaAccepted,
      installDirectory,
    };
    submittingRef.current = true;
    setDraft(saveSetupDraft({ destination, moduleId: captured.moduleId, desiredName: captured.displayName ?? id, instanceId: id, step: "download", installDirectory }));
    setSubmission(captured);
    setSubmissionError(null);
    const target = captured.target;
    if (target.transport === "local" && captured.runSetup) {
      setChecking(true);
      try {
        const report = await inspectLocalSetup(captured.moduleId);
        if (!mounted.current) { submittingRef.current = false; return; }
        if (report.moduleId !== captured.moduleId || report.checks.length === 0 || report.checks.some((check) => check.state !== "ready")) {
          setSubmissionError(report.checks.find((check) => check.state !== "ready")?.message ?? "Check this computer again before downloading.");
          submittingRef.current = false;
          return;
        }
      } catch (error) {
        setSubmissionError(errorMessage(error, "Could not check this computer."));
        submittingRef.current = false;
        return;
      } finally { setChecking(false); }
    }
    const started =
      target.transport === "ssh"
        ? await startJob(
            "create",
            id,
            id,
            (jobId) => createSshServerStreaming(jobId, target.nodeId, id, captured.moduleId, captured.runSetup, installDirectory),
            target.transport === "ssh" ? { ...target, nodeName: captured.nodeName } : target,
            { moduleId: captured.moduleId, runSetup: captured.runSetup, installDirectory },
          )
        : await startCreateJob(id, captured.moduleId, captured.runSetup, captured.displayName ?? id, captured.eulaAccepted,
            captured.runSetup && Object.keys(setupValues).length ? setupValues : undefined, installDirectory);
    if (started) {
      trackCreatedServerName(started, captured.target, captured.serverId, captured.displayName ?? captured.serverId);
      trackCreatedServerBanner(
        started,
        captured.target,
        captured.serverId,
        captured.bannerStyle,
      );
    } else {
      submittingRef.current = false;
      setSubmissionError("Desktop job collection is unavailable.");
    }
    // Acceptance is not completion: only the selected shared job's terminal event releases the form.
  }

  async function retrySetup() {
    if (
      !native ||
      !submission ||
      (submission.target.transport === "ssh" && !submittedNode) ||
      !partialServer ||
      !recoveryFolderReady ||
      !termsReady ||
      !gameSetupReady ||
      submittingRef.current ||
      busy
    )
      return;
    const captured = submission;
    const target = submission.target;
    if (
      activeJobs.some(
        (job) =>
          job.serverId === captured.serverId &&
          (target.transport === "ssh" ? job.target?.transport === "ssh" && job.target.nodeId === target.nodeId : !job.target || job.target.transport === "local"),
      )
    )
      return;
    submittingRef.current = true;
    setSubmissionError(null);
    const started = await startJob(
      "setup",
      captured.serverId,
      captured.serverId,
      (jobId) =>
        target.transport === "ssh" ? setupSshServerStreaming(jobId, target.nodeId, captured.serverId, captured.installDirectory) : setupLocalServerStreaming(jobId, captured.serverId, requiresMinecraftTerms && eulaAccepted,
          Object.keys(setupValues).length ? { ...setupValues, ...(setupValues.directory ? { directory: captured.installDirectory } : {}) } : undefined, undefined, captured.installDirectory),
      target.transport === "ssh" ? { ...target, nodeName: captured.nodeName } : target,
      { moduleId: captured.moduleId, runSetup: true, installDirectory: captured.installDirectory },
    );
    if (started) {
      trackCreatedServerName(started, captured.target, captured.serverId, captured.displayName ?? captured.serverId);
      trackCreatedServerBanner(
        started,
        captured.target,
        captured.serverId,
        captured.bannerStyle,
      );
    } else submittingRef.current = false;
  }

  const installMissing =
    !ssh && local?.status === "ready" && !localReady;
  const browseHref = gameCatalogHref("/games", destination, scenario?.name);
  const title = resolvedModule;
  const machineName = ssh ? node?.name ?? "Unavailable SSH machine" : "This computer";
  if (!native && !scenario) {
    const browserGame = browserGames.find((game) => game.id === requestedModule);
    return <section className="games-page">
      <Link className="games-back" to="/games">← Browse games</Link>
      {browserGame ? <InstallGameHeading game={browserGame} /> : <h2>Download a game server</h2>}
      {browserGame && <TerrariaWindowsRequirement moduleId={browserGame.id} />}
      <div className="games-empty">
        <h3>Available in alphagsm-desktop</h3>
        <p>Use the desktop app to choose a machine, download the server files and track setup.</p>
        <Link className="action-button" to={setupForGameHref(undefined, requestedModule)}>Set up alphagsm-desktop</Link>
      </div>
    </section>;
  }
  return (
    <section className={requestedModule ? "games-page install-page" : "panel page-stack"}>
      <GuidedSetupSteps current={state.job?.status === "completed" ? "join" : !available || missingDocker ? "prepare" : "download"} />
      <Link className="games-back" to={browseHref}>← Browse games</Link>
      {requestedModule && title ? <InstallGameHeading game={title} /> :
        <h2>{requestedModule ? "Review installation" : "Download a game server"}</h2>}
      {scenario ? (
        <div className="status-banner" role="status">
          Preview only. Use the desktop app without a preview scenario to create
          or set up a server.
        </div>
      ) : null}
      <form
        className={requestedModule ? "install-form page-stack" : "page-stack"}
        onSubmit={(event) => void handleSubmit(event)}
      >
        {requestedModule && <h3>Installation details</h3>}
        <DestinationSelect destination={destination} onDestination={onDestination} fleet={fleet} disabled={busy} />
        {ssh ? (
          <>
            {!node ? (
              <div className="status-banner status-banner-error" role="alert">
                {fleet.loading
                  ? "Loading SSH destination..."
                  : "SSH destination is unavailable. Select a saved machine to continue."}
              </div>
            ) : (
              <p className="panel-copy">
                Remote machine · {node.name} ({node.host})
              </p>
            )}
            {fleet.error ? (
              <div className="status-banner status-banner-error" role="alert">
                {fleet.error}
              </div>
            ) : null}
            {node && fleet.inventoryByNode[node.id]?.error ? (
              <div className="status-banner status-banner-error" role="alert">
                {fleet.inventoryByNode[node.id].error}
                <button
                  className="action-button action-button-secondary"
                  type="button"
                  disabled={!native || busy}
                  onClick={() => void fleet.retryNode(node.id)}
                >
                  Retry connection
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {local?.status === "loading" ? (
              <div className="status-banner">
                Loading local environment before create...
              </div>
            ) : null}
            {local?.error ? (
              <div className="status-banner status-banner-error" role="alert">
                {local.error}
              </div>
            ) : null}
            {(!localReady || !requestedModule) && <div className="button-row">
              <button
                className="action-button action-button-secondary"
                type="button"
                disabled={!native || busy}
                onClick={() => void local?.refresh(true)}
              >
                Refresh environment
              </button>
            </div>}
            {(installMissing || (missingDocker && runSetup)) && <article className="games-empty">
              <h3>Get ready to host a game</h3>
              <p>{missingDocker ? "This computer uses Docker. Set it up before downloading the server files." : "Set up AlphaGSM on this computer to download the server files."}</p>
              <Link className="action-button" to={setupForGameHref(scenario?.name, requestedModule ?? selectedModule?.id)}>Set up this computer</Link>
            </article>}
          </>
        )}
        <div className="inline-form-row">
          <label className="form-field">
            <span className="config-editor-label">Server name</span>
            <input
              className="command-input"
              name="server-id"
              maxLength={160}
              disabled={busy || gameChoiceLocked}
              onChange={(event) => {
                const name = event.target.value;
                setDesiredName(name);
                if (!draft?.operationId) setDraft(saveSetupDraft({ destination, moduleId: selectedModule?.id ?? requestedModule ?? moduleId,
                  desiredName: name, instanceId: allocateInstanceId(name, registered), step: "download" }));
              }}
              aria-describedby="server-name-hint"
              placeholder="Friday night"
              value={desiredName}
            />
          </label>
          {!requestedModule && <label className="form-field">
            <span className="config-editor-label">Filter games</span>
            <input
              className="command-input"
              disabled={busy}
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search by id, alias, or namespace"
              value={searchText}
            />
          </label>}
          {!requestedModule && <label className="form-field">
            <span className="config-editor-label">Initial banner style</span>
            <select
              className="fleet-card-select-input"
              disabled={busy}
              onChange={(event) =>
                setBannerStyle(event.target.value as ServerBannerStyle)
              }
              value={bannerStyle}
            >
              {serverBannerStyleOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>}
        </div>
        <p id="server-name-hint" className="install-hint">Choose a name your friends will recognize.</p>
        {requestedModule && ready && !selectedModule && available && <div className="status-banner status-banner-error" role="alert">
          {title?.disabledReason || `The selected game is not available on ${machineName}.`} <Link to={browseHref}>Choose another game</Link>
        </div>}
        {requiresMinecraftTerms && runSetup && <section className="detail-card page-stack" aria-label="Publisher agreement">
          <h3>Minecraft agreement</h3>
          <p>Read the <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">Minecraft End User License Agreement</a> before downloading and starting this server.</p>
          <label className="checkbox-row"><input type="checkbox" checked={eulaAccepted} disabled={busy} onChange={(event) => setAcceptedAgreementScope(event.target.checked ? agreementScope : null)} /><span>I have read and accept the Minecraft EULA.</span></label>
        </section>}
        {native && !ssh && runSetup && localReady && selectedModule && <WindowsTerrariaSetup moduleId={selectedModule.id} disabled={busy} />}
        {selectedModule && <GameSetupRequirements moduleId={selectedModule.id} enabled={native && !ssh && runSetup && Boolean(localReady)} disabled={busy}
          hideOptionalDirectory onChange={setSetupValues} onReady={setRequirementsReady} />}
        {native && available && !gameChoiceLocked && <InstallationFolderSettings nodeId={ssh ? nodeId : null}
          serverId={serverId} enabled disabled={busy} explicitDirectory={setupValues.directory} onChange={setFolderChoice} />}
        <details className="install-options">
          <summary>Advanced options</summary>
          {selectedModule && <p className="install-hint">Game module · {selectedModule.id}</p>}
          <label className="form-field"><span>Instance ID</span><input className="command-input" value={serverId} readOnly /></label>
          <p className="install-hint">This stable ID identifies the installation on {machineName}.</p>
          <label className="checkbox-row">
            <input type="checkbox" checked={!runSetup} disabled={busy || gameChoiceLocked} onChange={(event) => setRunSetup(!event.target.checked)} />
            <span>Register only — skip downloading server files.</span>
          </label>
        </details>
        <div className="detail-card install-submit">
          {!requestedModule && <p className="panel-copy">
            Selected game: {selectedModule ? `${selectedModule.displayName} (${selectedModule.id})` : "None"}
          </p>}
          {runSetup && <p className="install-hint">Download size and any undeclared game requirements remain unknown. Follow game-specific instructions in Activity before retrying. Shared Steam download accounts are configured in Runtime & Config.</p>}
          <p className="panel-copy">{runSetup
            ? `Server files will download to ${ssh ? machineName : "this computer"}. Start the server when you’re ready.`
            : `Register the server on ${ssh ? machineName : "this computer"} and download its files later.`}</p>
          <button
            className="action-button"
            type="submit"
            disabled={
              !native || !canSubmitOperation || !termsReady || !gameSetupReady || !folderChoice.ready || !ready || !selectedModule || !serverId.trim() || busy || Boolean(matchingActive)
            }
          >
            {checking ? "Checking computer..." : busy ? "Creating..." : runSetup ? "Download & set up" : "Register only"}
          </button>
        </div>
        {submissionError ? (
          <div className="status-banner status-banner-error" role="alert">
            {submissionError}
            {failureHint ? <p>{failureHint}</p> : null}
          </div>
        ) : null}
        {draft?.operationId && !busy && <button className="action-button action-button-secondary" type="button" onClick={onNew}>
          Start a new server
        </button>}
        {state.job && submission ? (
          <>
          {partialServer && !recoveryFolderReady && <p className="status-banner status-banner-error" role="alert">The original installation folder is unavailable. Open this server to check its folder before retrying.</p>}
          <ServerCreationProgress
            job={state.job}
            submission={submission}
            partialServer={partialServer}
            canRetry={native && termsReady && gameSetupReady && recoveryFolderReady && (submission.target.transport === "local" || Boolean(submittedNode)) && !busy}
            onRetry={retrySetup}
            scenarioName={scenario?.name}
            inventoryMessage={inventoryMessage}
          />
          </>
        ) : null}
        {catalog.state === "loading" ? (
          <div className="status-banner">Loading available games…</div>
        ) : null}
        {catalog.error ? (
          <div className="status-banner status-banner-error" role="alert">
            {catalog.error} <button className="games-inline-button" type="button" onClick={retry}>Retry catalog</button>
          </div>
        ) : null}
        {!requestedModule && <GameModulePicker
          modules={modules}
          selectedModuleId={moduleId}
          searchText={searchText}
          onSelect={(id) => {
            if (gameChoiceLocked) return;
            setSubmission(null);
            setSubmissionError(null);
            setModuleId(id);
          }}
          disabled={busy || gameChoiceLocked}
        />}
      </form>
    </section>
  );
}
