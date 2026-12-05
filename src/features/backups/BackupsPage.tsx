import { startTransition, useCallback, useState } from "react";
import { ConsolePanel } from "../../components/ConsolePanel";
import { StatCard } from "../../components/StatCard";
import { useScreenshotScenario } from "../demo/scenarios";
import { useLocalEnvironment } from "../local/useLocalEnvironment";
import { useJobStream } from "../jobs/useJobStream";
import { isTauriRuntime } from "../../platform/runtime";
import { useAppTheme } from "../../app/theme";
import backupsVault from "../../assets/page-art/backups-data-vault.svg";
import backupsVaultLight from "../../assets/page-art/backups-data-vault-light.svg";

type BackupAction = "backup" | "restore";

export function BackupsPage() {
  const liveEnvironment = useLocalEnvironment();
  const screenshotScenario = useScreenshotScenario();
  const theme = useAppTheme();
  const { status, environment } =
    screenshotScenario?.localEnvironmentState ?? liveEnvironment;
  const scenarioSearch = screenshotScenario
    ? `?scenario=${encodeURIComponent(screenshotScenario.name)}`
    : "";

  const servers = environment?.servers ?? [];
  const [selectedServerId, setSelectedServerId] = useState<string>("");
  const [pendingAction, setPendingAction] = useState<BackupAction>("backup");
  const [outputLines, setOutputLines] = useState<string[]>([]);
  const { state: streamState, startServerJob } = useJobStream();

  const effectiveServerId =
    selectedServerId || servers[0]?.id || "";

  const handleStart = useCallback(
    async (action: BackupAction) => {
      if (!effectiveServerId) return;
      startTransition(() => {
        setOutputLines([]);
        setPendingAction(action);
      });
      await startServerJob(effectiveServerId, action, effectiveServerId);
    },
    [effectiveServerId, startServerJob],
  );

  // Collect raw lines from streaming job for the console panel
  const liveLines = streamState.job?.rawLines ?? [];
  const displayLines = liveLines.length > 0 ? liveLines : outputLines;

  const completedJobs = streamState.job && !streamState.isRunning ? 1 : 0;
  const serverCount = servers.length;

  const isLocalReady =
    status === "ready" && environment?.supported && environment?.alphagsmInstalled;
  const heroArt = theme === "light" ? backupsVaultLight : backupsVault;

  return (
    <div className="page-stack">
      <section className="panel">
        <p className="eyebrow">Data Safety</p>
        <h2>Backups</h2>
        <p className="panel-copy">
          Trigger and monitor backup and restore operations for local game servers.
          Output streams live as the AlphaGSM backup process runs.
        </p>
      </section>

      <section className="module-hero" aria-label="Backups page banner">
        <img
          alt="Data vault illustration for backup operations."
          className="module-hero-image"
          src={heroArt}
          style={{ objectPosition: "center center" }}
        />
        <div className="module-hero-overlay">
          <div className="module-brand-row">
            <span className="module-brand-mark module-brand-mark-cyan">BCK</span>
            <span className="module-brand-caption">Data Safety</span>
          </div>
          <p className="eyebrow">Local Operations</p>
          <h3>Server Backups</h3>
          <p className="panel-copy">
            On-demand backup and restore with live streaming output from AlphaGSM.
          </p>
        </div>
        <p className="module-hero-credit">First-party operations artwork stored in this repository.</p>
      </section>

      <section className="panel page-stack">
        <div className="stats-grid">
          <StatCard
            label="Servers"
            value={serverCount}
            detail="Available for backup"
            tone="default"
          />
          <StatCard
            label="Recent Jobs"
            value={completedJobs}
            detail="Since page load"
            tone={completedJobs > 0 ? "success" : "default"}
          />
          <StatCard
            label="Status"
            value={streamState.isRunning ? "Running" : "Idle"}
            detail={streamState.isRunning ? `${pendingAction} in progress` : "Ready"}
            tone={streamState.isRunning ? "warning" : "default"}
          />
        </div>

        {!isLocalReady && !screenshotScenario ? (
          <p className="panel-copy" style={{ color: "var(--warn)" }}>
            {status === "loading"
              ? "Detecting local AlphaGSM environment…"
              : "Local AlphaGSM is not available. Backup operations require the desktop app with AlphaGSM installed."}
          </p>
        ) : servers.length === 0 ? (
          <p className="panel-copy">No local servers found. Create a server first.</p>
        ) : (
          <>
            <div className="config-editor-row">
              <label className="config-editor-label" htmlFor="backup-server-select">
                Server
              </label>
              <select
                className="fleet-card-select-input"
                id="backup-server-select"
                onChange={(e) => setSelectedServerId(e.target.value)}
                value={effectiveServerId}
              >
                {servers.map((server) => (
                  <option key={server.id} value={server.id}>
                    {server.id}
                  </option>
                ))}
              </select>
            </div>

            <div className="action-row">
              <button
                className="action-button action-button-primary"
                disabled={streamState.isRunning || !isTauriRuntime()}
                onClick={() => void handleStart("backup")}
                type="button"
              >
                {streamState.isRunning && pendingAction === "backup"
                  ? "Backup Running…"
                  : "Run Backup"}
              </button>
              <button
                className="action-button action-button-secondary"
                disabled={streamState.isRunning || !isTauriRuntime()}
                onClick={() => void handleStart("restore")}
                type="button"
              >
                {streamState.isRunning && pendingAction === "restore"
                  ? "Restore Running…"
                  : "Run Restore"}
              </button>
              {!isTauriRuntime() ? (
                <span className="panel-copy" style={{ color: "var(--muted)", fontSize: "0.85em" }}>
                  Backup operations require the desktop app.
                </span>
              ) : null}
            </div>

            {displayLines.length > 0 ? (
              <div>
                <p className="eyebrow" style={{ marginBottom: "0.5rem" }}>
                  {streamState.isRunning
                    ? `Live output — ${pendingAction} — ${effectiveServerId}`
                    : `Last operation — ${pendingAction} — ${effectiveServerId}`}
                </p>
                <ConsolePanel
                  output={displayLines.join("\n")}
                  connected={streamState.isRunning}
                />
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
