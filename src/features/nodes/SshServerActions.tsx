import { listen } from "@tauri-apps/api/event";
import { startTransition, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ConsolePanel } from "../../components/ConsolePanel";
import { JobTimeline } from "../../components/JobTimeline";
import { useScreenshotScenario } from "../demo/scenarios";
import { useJobStream, useSharedJobs } from "../jobs/useJobStream";
import { useSshFleet } from "./useSshFleet";
import type { LocalServerCommandResult } from "../local/api";
import { isTauriRuntime } from "../../platform/runtime";
import {
  closeSshServerConsole,
  connectSshServerConsole,
  runSshServerCommand,
  sendSshServerConsoleInput,
  setupSshServerStreaming,
  type SshServerCommandName,
} from "./sshNodes";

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

const CONSOLE_OUTPUT_EVENT = "alphagsm-console-output";
const CONSOLE_EXIT_EVENT = "alphagsm-console-exit";
const MAX_CONSOLE_OUTPUT_CHARS = 120_000;
const DESKTOP_ONLY_SSH_MESSAGE = "SSH nodes are available in the desktop app.";

type ConsoleOutputEvent = {
  sessionId: string;
  chunk: string;
};

type ConsoleExitEvent = {
  sessionId: string;
  exitCode: number | null;
};

function appendConsoleOutput(current: string, chunk: string): string {
  const next = `${current}${chunk}`;
  if (next.length <= MAX_CONSOLE_OUTPUT_CHARS) {
    return next;
  }
  return next.slice(next.length - MAX_CONSOLE_OUTPUT_CHARS);
}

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
  const [pendingCommand, setPendingCommand] =
    useState<SshServerCommandName | null>(null);
  const [consoleOutput, setConsoleOutput] = useState("");
  const [consoleConnected, setConsoleConnected] = useState(false);
  const [consoleSessionId, setConsoleSessionId] = useState<string | null>(null);
  const [consolePreview, setConsolePreview] = useState<string | undefined>(
    undefined,
  );
  const [consoleLine, setConsoleLine] = useState("");
  const [consoleSending, setConsoleSending] = useState(false);
  const [consoleConnecting, setConsoleConnecting] = useState(false);
  const consoleConnectingRef = useRef(false);
  const commandInFlight = useRef(false);
  const consoleSessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (!consoleSessionId || !consoleConnected || !native) {
      return;
    }

    let active = true;
    let unlistenOutput: (() => void) | null = null;
    let unlistenExit: (() => void) | null = null;
    const sessionId = consoleSessionId;

    void (async () => {
      unlistenOutput = await listen<ConsoleOutputEvent>(
        CONSOLE_OUTPUT_EVENT,
        (event) => {
          if (!active || event.payload.sessionId !== sessionId) {
            return;
          }

          startTransition(() => {
            setConsoleOutput((current) =>
              appendConsoleOutput(current, event.payload.chunk),
            );
          });
        },
      );

      unlistenExit = await listen<ConsoleExitEvent>(
        CONSOLE_EXIT_EVENT,
        (event) => {
          if (
            !active ||
            event.payload.sessionId !== sessionId ||
            consoleSessionRef.current !== sessionId
          ) {
            return;
          }

          startTransition(() => {
            setConsoleConnected(false);
          });
        },
      );
    })();

    return () => {
      active = false;
      unlistenOutput?.();
      unlistenExit?.();
      void closeSshServerConsole(sessionId).catch(() => undefined);
    };
  }, [consoleConnected, consoleSessionId, native]);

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
    setResult(null);
    try {
      const nextResult = await runSshServerCommand(
        nodeId,
        serverId,
        command,
        null,
        null,
      );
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
      });
    } finally {
      commandInFlight.current = false;
    }
  }

  async function handleSetup() {
    if (
      !native ||
      !node ||
      !nodeId ||
      !serverId ||
      commandInFlight.current ||
      setupInFlight.current ||
      backgroundJob
    )
      return;
    setupInFlight.current = true;
    setError(null);
    setResult(null);
    const started = await startJob(
      "setup",
      serverId,
      serverId,
      (jobId) => setupSshServerStreaming(jobId, nodeId, serverId),
      { transport: "ssh", nodeId, nodeName: node.name },
    );
    if (!started) setupInFlight.current = false;
  }

  async function handleConnect() {
    if (
      !native ||
      !nodeId ||
      !serverId ||
      consoleConnectingRef.current ||
      backgroundJob ||
      setupInFlight.current
    ) {
      return;
    }

    consoleConnectingRef.current = true;
    setConsoleConnecting(true);
    setError(null);
    const previousSessionId = consoleSessionRef.current;
    if (previousSessionId) {
      consoleSessionRef.current = null;
      void closeSshServerConsole(previousSessionId).catch(() => undefined);
    }
    try {
      const launch = await connectSshServerConsole(nodeId, serverId);
      consoleSessionRef.current = launch.sessionId;
      startTransition(() => {
        setConsoleSessionId(launch.sessionId);
        setConsoleConnected(launch.launched);
        setConsoleOutput("");
        setConsolePreview(launch.commandPreview);
      });
    } catch (connectError) {
      startTransition(() => {
        setConsoleConnected(false);
        setError(actionErrorMessage(connectError));
      });
    } finally {
      consoleConnectingRef.current = false;
      setConsoleConnecting(false);
    }
  }

  async function handleConsoleLine() {
    if (
      !native ||
      !consoleSessionId ||
      !consoleConnected ||
      consoleSending ||
      consoleLine.length === 0
    ) {
      return;
    }

    setConsoleSending(true);
    setError(null);
    try {
      await sendSshServerConsoleInput(consoleSessionId, consoleLine);
      startTransition(() => {
        setConsoleLine("");
        setConsoleSending(false);
      });
    } catch (sendError) {
      startTransition(() => {
        setConsoleSending(false);
        setError(actionErrorMessage(sendError));
      });
    }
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
          . Status unknown until checked. Sector Alpha sign-in is not used.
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

        {native || Boolean(scenario && node) ? (
          <>
            <div className="button-row">
              {SSH_COMMANDS.map((item) => (
                <button
                  className="action-button"
                  disabled={
                    !native || pendingCommand !== null || Boolean(backgroundJob)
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
                  !native || pendingCommand !== null || Boolean(backgroundJob)
                }
                onClick={() => void handleSetup()}
                type="button"
              >
                {setupState.isRunning ? "Setting up…" : "Download and set up"}
              </button>
              <button
                className="action-button action-button-secondary"
                disabled={
                  !native || consoleConnecting || Boolean(backgroundJob)
                }
                onClick={() => void handleConnect()}
                type="button"
              >
                {consoleConnecting ? "Connecting console…" : "Connect console"}
              </button>
            </div>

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

            {error ? (
              <div className="status-banner status-banner-error" role="alert">
                {error}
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
                      Send line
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
