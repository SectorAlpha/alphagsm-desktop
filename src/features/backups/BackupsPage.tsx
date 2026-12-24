import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ConsolePanel } from "../../components/ConsolePanel";
import { listLocalServerBackupArchives } from "../local/api";
import { useScreenshotScenario } from "../demo/scenarios";
import { useLocalEnvironment } from "../local/useLocalEnvironment";
import { useJobStream } from "../jobs/useJobStream";
import { isTauriRuntime } from "../../platform/runtime";
import { useAppTheme } from "../../app/theme";
import backupsVault from "../../assets/page-art/backups-data-vault.svg";
import backupsVaultLight from "../../assets/page-art/backups-data-vault-light.svg";
import { errorMessage } from "../../platform/errors";

type BackupAction = "backup" | "restore";

export function BackupsPage() {
  const liveEnvironment = useLocalEnvironment();
  const screenshotScenario = useScreenshotScenario();
  const theme = useAppTheme();
  const { status, environment } =
    screenshotScenario?.localEnvironmentState ?? liveEnvironment;

  const servers = environment?.servers ?? [];
  const [selectedServerId, setSelectedServerId] = useState<string>("");
  const [pendingAction, setPendingAction] = useState<BackupAction>("backup");
  const [archives, setArchives] = useState<string[]>([]);
  const [archive, setArchive] = useState("");
  const [archiveError, setArchiveError] = useState("");
  const [loadingArchives, setLoadingArchives] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [archiveRevision, setArchiveRevision] = useState(0);
  const { state: streamState, startServerJob } = useJobStream();

  const effectiveServerId =
    selectedServerId || servers[0]?.id || "";

  useEffect(() => {
    let cancelled = false;
    setArchives([]); setArchive(""); setArchiveError(""); setConfirmRestore(false);
    if (!effectiveServerId || !isTauriRuntime() || screenshotScenario) return;
    setLoadingArchives(true);
    listLocalServerBackupArchives(effectiveServerId).then((names) => {
      if (!cancelled) setArchives(names);
    }).catch((error: unknown) => {
      if (!cancelled) setArchiveError(errorMessage(error, String(error)));
    }).finally(() => { if (!cancelled) setLoadingArchives(false); });
    return () => { cancelled = true; };
  }, [effectiveServerId, archiveRevision, screenshotScenario]);
  useEffect(() => { if (confirmRestore) cancelButton.current?.focus(); }, [confirmRestore]);
  function closeConfirmation() { setConfirmRestore(false); restoreButton.current?.focus(); }
  const handleStart = useCallback(async (action: BackupAction) => {
    if (loadingArchives || !effectiveServerId || (action === "restore" && !archives.includes(archive))) return;
    startTransition(() => { setPendingAction(action); });
    setConfirmRestore(false);
    await startServerJob(effectiveServerId, action, effectiveServerId, action === "restore" ? archive : undefined);
    restoreButton.current?.focus();
  }, [effectiveServerId, archive, archives, loadingArchives, startServerJob]);
  useEffect(() => {
    if (streamState.job && !streamState.isRunning) setArchiveRevision((revision) => revision + 1);
  }, [streamState.job?.id, streamState.isRunning]);

  // Collect raw lines from streaming job for the console panel
  const liveLines = streamState.job?.rawLines ?? [];
  const displayLines = liveLines;


  const isLocalReady =
    status === "ready" && environment?.supported && environment?.alphagsmInstalled;
  const heroArt = theme === "light" ? backupsVaultLight : backupsVault;

  return (
    <div className="page-stack">
      <section className="panel">
        <p className="eyebrow">Data Safety</p>
        <h2>Backups</h2>
        <p className="panel-copy">
          Backups require <code>zip</code> and restores require <code>unzip</code> on PATH.
          On Windows, set a filename-safe backup timestamp in <Link to="/config" style={{ textDecoration: "underline" }}>Runtime &amp; Config</Link>.
        </p>
      </section>

      <section className="panel page-stack">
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
                disabled={streamState.isRunning || confirmRestore}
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

            <div className="config-editor-row">
              <label className="config-editor-label" htmlFor="backup-archive">Backup archive</label>
              <select id="backup-archive" className="fleet-card-select-input" value={archive} disabled={loadingArchives || streamState.isRunning || confirmRestore} onChange={(event) => setArchive(event.target.value)}>
                <option value="">{loadingArchives ? "Loading archives…" : "Choose an archive"}</option>
                {archives.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
              {!loadingArchives && archives.length === 0 && <p className="panel-copy">No backup archives available for this server.</p>}
              <button className="activity-text-button" type="button" disabled={streamState.isRunning || confirmRestore || loadingArchives || !isTauriRuntime()} onClick={() => setArchiveRevision((revision) => revision + 1)}>Refresh archives</button>
            </div>
            {archiveError && <p role="alert">{archiveError}</p>}
            {streamState.error && <p role="alert">{streamState.error}</p>}
            <div className="action-row">
              <button
                className="action-button action-button-primary"
                disabled={streamState.isRunning || confirmRestore || loadingArchives || !isTauriRuntime()}
                onClick={() => void handleStart("backup")}
                type="button"
              >
                {streamState.isRunning && pendingAction === "backup"
                  ? "Backup Running…"
                  : "Run Backup"}
              </button>
              <button
                className="action-button action-button-secondary"
                ref={restoreButton}
                disabled={streamState.isRunning || !isTauriRuntime() || !archive}
                onClick={() => setConfirmRestore(true)}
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

            {confirmRestore && <div className="restore-confirmation" role="dialog" aria-modal="true" aria-label={`Restore ${effectiveServerId}`} onKeyDown={(event) => {
              if (event.key === "Escape") { event.preventDefault(); closeConfirmation(); }
              if (event.key === "Tab") { event.preventDefault(); const buttons = event.currentTarget.querySelectorAll("button"); const next = document.activeElement === buttons[0] ? buttons[1] : buttons[0]; next?.focus(); }
            }}>
              <h3>Restore {effectiveServerId}</h3>
              <p>Restore archive <strong>{archive}</strong> to <strong>{effectiveServerId}</strong>. AlphaGSM will stop this server if it is running and replace files from this archive.</p>
              <div className="button-row"><button ref={cancelButton} className="action-button action-button-secondary" type="button" onClick={closeConfirmation}>Cancel</button>
                <button className="action-button" type="button" onClick={() => void handleStart("restore")}>Confirm restore</button></div>
            </div>}
            {displayLines.length > 0 ? (
              <div>
                <p className="eyebrow" style={{ marginBottom: "0.5rem" }}>
                  {streamState.isRunning
                    ? `Live output — ${streamState.job?.command ?? pendingAction} — ${streamState.job?.serverId ?? effectiveServerId}`
                    : `Last operation — ${streamState.job?.command ?? pendingAction} — ${streamState.job?.serverId ?? effectiveServerId}`}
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

    </div>
  );
}
