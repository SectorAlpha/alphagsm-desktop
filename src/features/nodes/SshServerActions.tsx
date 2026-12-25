import { useServerTelemetry } from "../servers/useServerTelemetry";
import { inspectServerTelemetry, type TelemetryTarget } from "../servers/serverTelemetry";
import { serverIdentity } from "../servers/serverTargets";
import { ServerTelemetryPanel } from "../servers/ServerTelemetryPanel";
import { startTransition, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ConsolePanel } from "../../components/ConsolePanel";
import { JobTimeline } from "../../components/JobTimeline";
import { useScreenshotScenario } from "../demo/scenarios";
import { useJobStream, useSharedJobs } from "../jobs/useJobStream";
import { useSshFleet } from "./useSshFleet";
import { useSshServerConsole } from "./useSshServerConsole";
import type { LocalServerCommandResult } from "../local/api";
import { isTauriRuntime } from "../../platform/runtime";
import {
  runSshServerCommand,
  setupSshServerStreaming,
  type SshServerCommandName,
} from "./sshNodes";
import { sshFailureKind } from "./sshFailure";

const SSH_COMMANDS: Array<{
  command: SshServerCommandName;
  label: string;
  pending: string;
}> = [
  { command: "start", label: "Start", pending: "Starting…" },
  { command: "stop", label: "Stop", pending: "Stopping…" },
  { command: "restart", label: "Restart", pending: "Restarting…" },
  { command: "status", label: "Status", pending: "Checking status…" },
  { command: "info", label: "Info", pending: "Reading info…" },
  { command: "logs", label: "Logs", pending: "Reading logs…" },
  { command: "doctor", label: "Doctor", pending: "Diagnosing…" },
];

const DESKTOP_ONLY_SSH_MESSAGE = "SSH nodes are available in the desktop app.";

function actionErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.length > 0) {
    return error;
  }
  return "SSH server action failed.";
}

export function SshServerActions() {
  const { nodeId, serverId } = useParams();
  return <SshServerActionView key={JSON.stringify([nodeId, serverId])} />;
}

function SshServerActionView() {
  const { nodeId, serverId } = useParams();
  const desktop = isTauriRuntime();
  const scenario = useScreenshotScenario();
  const fleet = useSshFleet();
  const node = (scenario?.sshNodes ?? fleet.nodes).find(
    (entry) => entry.id === nodeId,
  );
  const native = desktop && !scenario && Boolean(node);
  const telemetryTarget: TelemetryTarget = { id: serverId ?? "", source: { transport: "ssh", nodeId: nodeId ?? "" } };
  const telemetry = useServerTelemetry(nodeId && serverId ? [telemetryTarget] : [], native);
  const current = telemetry.byId[serverIdentity(telemetryTarget.source, telemetryTarget.id)];
  const stopped = current?.state === "offline" && current.runtimeRunning !== true;
  const [checkingSetup, setCheckingSetup] = useState(false);
  const { state: setupState, startJob } = useJobStream();
  const { activeJobs, jobs } = useSharedJobs();
  const [observedJobId, setObservedJobId] = useState<string | null>(null);
  const matches = (job: {
    serverId: string | null;
    target?: { transport: string; nodeId?: string };
  }) =>
    job.serverId === serverId &&
    job.target?.transport === "ssh" &&
    job.target.nodeId === nodeId;
  const backgroundJob = activeJobs.find(matches);
  const setupJob =
    setupState.job && matches(setupState.job) ? setupState.job : null;
  const observedJob = jobs.find(
    (job) => job.id === observedJobId && matches(job),
  );
  const displayedJob = backgroundJob ?? setupJob ?? observedJob;
  useEffect(() => {
    if (backgroundJob) setObservedJobId(backgroundJob.id);
  }, [backgroundJob?.id]);
  const setupInFlight = useRef(false);
  useEffect(() => {
    if (
      setupJob &&
      setupJob.status !== "queued" &&
      setupJob.status !== "running"
    )
      setupInFlight.current = false;
  }, [setupJob]);
  const [result, setResult] = useState<LocalServerCommandResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The command outlasted its deadline and may still be running on the machine.
  const [stillRunning, setStillRunning] = useState(false);
  const [pendingCommand, setPendingCommand] =
    useState<SshServerCommandName | null>(null);
  const sshConsole = useSshServerConsole(native, nodeId, serverId);
  const { output: consoleOutput, connected: consoleConnected,
    sessionId: consoleSessionId, preview: consolePreview,
    sending: consoleSending, connecting: consoleConnecting } = sshConsole;
  const [consoleLine, setConsoleLine] = useState("");
  const commandInFlight = useRef(false);

  async function handleCommand(command: SshServerCommandName) {
    if (
      !native ||
      !nodeId ||
      !serverId ||
      commandInFlight.current ||
      setupInFlight.current ||
      backgroundJob
    ) {
      return;
    }

    commandInFlight.current = true;
    setPendingCommand(command);
    setError(null);
    setStillRunning(false);
    setResult(null);
    try {
      const nextResult = await runSshServerCommand(
        nodeId,
        serverId,
        command,
        null,
        null,
      );
      if (["start", "stop", "restart"].includes(command)) await telemetry.refresh();
      startTransition(() => {
        setResult(nextResult);
        setPendingCommand(null);
        if (!nextResult.success) {
          const label = SSH_COMMANDS.find(
            (item) => item.command === command,
          )!.label;
          setError(
            `${label} failed${nextResult.exitCode === null ? "" : ` (exit code ${nextResult.exitCode})`}.`,
          );
        }
      });
    } catch (commandError) {
      startTransition(() => {
        setPendingCommand(null);
        setError(actionErrorMessage(commandError));
        setStillRunning(sshFailureKind(commandError) === "still-running");
      });
    } finally {
      commandInFlight.current = false;
    }
  }

  async function handleSetup() {
    if (!native || !node || !nodeId || !serverId || !stopped || commandInFlight.current || setupInFlight.current || backgroundJob) return;
    setupInFlight.current = true;
    setCheckingSetup(true);
    setError(null);
    setStillRunning(false);
    setResult(null);
    let started: string | null = null;
    try {
      const latest = await inspectServerTelemetry(telemetryTarget);
      if (latest.state !== "offline" || latest.runtimeRunning === true) {
        setError(latest.runtimeRunning || latest.state === "online"
          ? "Stop the server before downloading or setting it up."
          : "Check that the server is stopped before downloading or setting it up.");
        void telemetry.refresh();
        return;
      }
      started = await startJob("setup", serverId, serverId,
        (jobId) => setupSshServerStreaming(jobId, nodeId, serverId),
        { transport: "ssh", nodeId, nodeName: node.name });
    } catch (failure) {
      setError(actionErrorMessage(failure));
    } finally {
      setCheckingSetup(false);
      if (!started) setupInFlight.current = false;
    }
  }

  async function handleConnect() {
    if (backgroundJob || setupInFlight.current || consoleConnected || consoleConnecting) return;
    setError(null);
    await sshConsole.connect();
  }

  async function handleConsoleLine() {
    setError(null);
    if (await sshConsole.send(consoleLine)) setConsoleLine("");
  }

  if (!nodeId || !serverId) {
    return (
      <section className="panel">
        <h2>SSH server</h2>
        <p className="panel-copy">
          This SSH server route is missing a node or server id.
        </p>
      </section>
    );
  }

  return (
    <div className="page-stack">
      <section className="panel page-stack">
        <p className="eyebrow">SSH</p>
        <h2>{serverId}</h2>
        <p className="panel-copy">
          {node
            ? `${node.name} · ${node.user}@${node.host}:${node.port}`
            : nodeId}
          .
        </p>
        <div className="button-row">
          <Link
            className="action-button action-button-secondary"
            to={
              scenario
                ? `/servers?scenario=${encodeURIComponent(scenario.name)}`
                : "/servers"
            }
          >
            Back to Fleet
          </Link>
          <Link
            to={
              scenario
                ? `/nodes?scenario=${encodeURIComponent(scenario.name)}`
                : "/nodes"
            }
          >
            Back to nodes
          </Link>
        </div>
        {scenario ? (
          <p className="status-banner">
            Preview only. SSH actions require the desktop app without a preview
            scenario.
          </p>
        ) : null}
        {desktop && !scenario && !node ? (
          <p className="status-banner" role="alert">
            {fleet.loading
              ? "Loading SSH machine..."
              : "SSH machine is unavailable. Select a saved machine from Nodes."}
          </p>
        ) : null}
        {fleet.error ? (
          <p className="status-banner status-banner-error" role="alert">
            {fleet.error}
          </p>
        ) : null}

        {native && nodeId && serverId && <ServerTelemetryPanel target={{ id: serverId, source: { transport: "ssh", nodeId } }} />}

        {native || Boolean(scenario && node) ? (
          <>
            <div className="button-row">
              {SSH_COMMANDS.map((item) => (
                <button
                  className="action-button"
                  disabled={
                    !native || checkingSetup || pendingCommand !== null || Boolean(backgroundJob)
                  }
                  key={item.command}
                  onClick={() => void handleCommand(item.command)}
                  type="button"
                >
                  {pendingCommand === item.command ? item.pending : item.label}
                </button>
              ))}
            </div>
            <div className="button-row">
              <button
                className="action-button"
                disabled={
                  !native || !stopped || checkingSetup || pendingCommand !== null || Boolean(backgroundJob)
                }
                aria-describedby={!stopped ? "ssh-setup-status" : undefined}
                onClick={() => void handleSetup()}
                type="button"
              >
                {checkingSetup ? "Checking server…" : setupState.isRunning ? "Setting up…" : "Download and set up"}
              </button>
              {!consoleConnected && <button
                className="action-button action-button-secondary"
                disabled={
                  !native || checkingSetup || consoleConnecting || Boolean(backgroundJob)
                }
                onClick={() => void handleConnect()}
                type="button"
              >
                {consoleConnecting ? "Connecting console…" : "Connect console"}
              </button>}
            </div>

            {native && !stopped && <p id="ssh-setup-status" className="panel-copy">{current?.runtimeRunning || current?.state === "online"
              ? "Stop the server before downloading or setting it up."
              : "Setup is available after the server is confirmed offline."}</p>}

            {displayedJob ? (
              <section
                className="command-output-panel"
                aria-label="SSH setup progress"
              >
                <JobTimeline jobs={[displayedJob]} />
                <ConsolePanel
                  output={displayedJob.rawLines.join("\n")}
                  connected={
                    displayedJob.status === "running" ||
                    displayedJob.status === "queued"
                  }
                />
              </section>
            ) : null}

            {error || sshConsole.error ? (
              <div className="status-banner status-banner-error" role="alert">
                {error ?? sshConsole.error}
                {error && stillRunning ? (
                  <button
                    className="action-button action-button-secondary"
                    disabled={pendingCommand !== null}
                    onClick={() => void handleCommand("status")}
                    type="button"
                  >
                    Check server status
                  </button>
                ) : null}
              </div>
            ) : null}

            {result ? (
              <div className="command-output-panel">
                {result.success ? (
                  <p className="status-banner" role="status">
                    {SSH_COMMANDS.find(
                      (item) => item.command === result.command,
                    )?.label ?? result.command}{" "}
                    completed.
                  </p>
                ) : null}
                <p className="command-preview">{result.commandPreview}</p>
                <pre aria-label="SSH command stdout">{result.stdout}</pre>
                <pre aria-label="SSH command stderr">{result.stderr}</pre>
              </div>
            ) : null}

            {consoleSessionId ? (
              <>
                <ConsolePanel
                  commandPreview={consolePreview}
                  connected={consoleConnected}
                  output={consoleOutput}
                />
                {consoleConnected ? (
                  <button className="action-button action-button-secondary" type="button" onClick={() => void sshConsole.disconnect()}>
                    Disconnect console
                  </button>
                ) : null}
                <p className="panel-copy">Disconnecting the console leaves the game server running.</p>
                {sshConsole.delivered ? <p className="panel-copy" role="status">Command sent. Check the console for a response.</p> : null}
                <div className="command-input-row">
                  <label
                    className="config-editor-label"
                    htmlFor="ssh-console-line"
                  >
                    Console line
                  </label>
                  <div className="command-input-actions">
                    <input
                      className="command-input"
                      disabled={!native || !consoleConnected || consoleSending}
                      id="ssh-console-line"
                      onChange={(event) => setConsoleLine(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleConsoleLine();
                        }
                      }}
                      value={consoleLine}
                    />
                    <button
                      className="action-button"
                      disabled={
                        !native ||
                        !consoleConnected ||
                        consoleSending ||
                        consoleLine.length === 0
                      }
                      onClick={() => void handleConsoleLine()}
                      type="button"
                    >
                      {consoleSending ? "Sending…" : "Send line"}
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </>
        ) : !desktop && !scenario ? (
          <p>{DESKTOP_ONLY_SSH_MESSAGE}</p>
        ) : null}
      </section>
    </div>
  );
}
