import { createPortal } from "react-dom";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CHECK_DESKTOP_UPDATES, readDesktopPreferences } from "../settings/desktopPreferences";
import { useSharedJobs } from "../jobs/useJobStream";
import { persistDeviceState } from "../setup/deviceState";
import {
  checkDesktopUpdate, downloadDesktopUpdate, getDesktopUpdateStatus,
  installDesktopUpdate, listenDesktopUpdateProgress, RELEASES_URL,
  openDesktopReleasePage, type DesktopUpdate, type DesktopUpdateStatus, type UpdateProgress,
} from "./updateApi";
import { errorMessage } from "../../platform/errors";
import "./desktopUpdates.css";

type Phase = "idle" | "checking" | "available" | "downloading" | "verifying" | "ready" | "installing" | "current" | "error";
const DISMISSED = "alphagsm.dismissedDesktopUpdate";
function dismissedVersion() {
  try { return localStorage.getItem(DISMISSED); } catch { return null; }
}
function message(error: unknown) {
  return errorMessage(error, "Unable to check for updates. Try again.");
}

/** A non-modal prompt: checking or deferring updates never blocks server management. */
export function DesktopUpdates({ enabled }: { enabled: boolean }) {
  const [status, setStatus] = useState<DesktopUpdateStatus | null>(null);
  const [update, setUpdate] = useState<DesktopUpdate | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<UpdateProgress>({ phase: "downloading", downloaded: 0, total: null });
  const alive = useRef(false);
  const operating = useRef(false);
  const checked = useRef(false);
  const disposeProgress = useRef<(() => void) | null>(null);
  const { activeJobs } = useSharedJobs();

  const check = useCallback(async (manual: boolean) => {
    if (operating.current) return;
    operating.current = true; checked.current = true;
    setPhase("checking"); setError(null);
    if (manual) setOpen(true);
    try {
      const current = await getDesktopUpdateStatus();
      const found = await checkDesktopUpdate();
      if (!alive.current) return;
      setStatus(current); setUpdate(found); setPhase(found ? "available" : "current");
      if (manual || (readDesktopPreferences().automaticUpdates && found && dismissedVersion() !== found.version)) setOpen(true);
    } catch (cause) {
      if (alive.current) { setError(message(cause)); setPhase("error"); }
    } finally { operating.current = false; }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    alive.current = true;
    void getDesktopUpdateStatus().then(value => { if (alive.current) setStatus(value); }).catch(() => undefined);
    const startup = window.setTimeout(() => { if (!checked.current && readDesktopPreferences().automaticUpdates) void check(false); }, 5000);
    return () => {
      alive.current = false; window.clearTimeout(startup);
      disposeProgress.current?.(); disposeProgress.current = null;
    };
  }, [enabled, check]);

  useEffect(() => {
    if (!enabled || !open || phase === "installing") return;
    let cancelled = false;
    const refresh = () => void getDesktopUpdateStatus().then(value => {
      if (!cancelled) setStatus(value);
    }).catch(() => undefined);
    const timer = window.setInterval(refresh, 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [enabled, open, phase]);

  useEffect(() => {
    if (!enabled) return;
    const requested = () => {
      setOpen(true);
      if (!["available", "ready", "downloading", "verifying", "checking", "installing"].includes(phase)) void check(true);
    };
    window.addEventListener(CHECK_DESKTOP_UPDATES, requested);
    return () => window.removeEventListener(CHECK_DESKTOP_UPDATES, requested);
  }, [enabled, phase, check]);

  async function download() {
    if (operating.current || status?.installationMode !== "automatic") return;
    operating.current = true; setError(null); setPhase("downloading"); setProgress({ phase: "downloading", downloaded: 0, total: null });
    try {
      const dispose = await listenDesktopUpdateProgress(value => {
        if (alive.current) { setProgress(value); setPhase(value.phase === "verifying" ? "verifying" : "downloading"); }
      });
      if (!alive.current) { dispose(); return; }
      disposeProgress.current = dispose;
      await downloadDesktopUpdate();
      if (alive.current) setPhase("ready");
    } catch (cause) {
      if (alive.current) { setError(message(cause)); setPhase("error"); }
    } finally {
      disposeProgress.current?.(); disposeProgress.current = null; operating.current = false;
    }
  }

  async function install() {
    if (operating.current || activeJobs.length || status?.busyReason) return;
    operating.current = true; setError(null);
    let installing = false;
    try {
      const current = await getDesktopUpdateStatus();
      if (!alive.current) return;
      setStatus(current);
      if (current.busyReason) return;
      await persistDeviceState();
      setPhase("installing"); installing = true;
      await installDesktopUpdate();
    } catch (cause) {
      if (alive.current) { setError(message(cause)); setPhase(installing ? "error" : "ready"); }
    } finally { operating.current = false; }
  }

  function later() {
    if (phase === "installing") return;
    if (update) { try { localStorage.setItem(DISMISSED, update.version); } catch { /* Dismiss for this session. */ } }
    setOpen(false);
  }
  if (!enabled) return null;
  const busy = Boolean(activeJobs.length || status?.busyReason);
  const busyReason = status?.busyReason || (activeJobs.length ? "Wait for active server jobs to finish before updating." : null);
  const percent = progress.total && progress.total > 0
    ? Math.min(100, Math.max(0, Math.round(progress.downloaded / progress.total * 100))) : null;
  return <>
    <button className="workspace-theme desktop-updates-trigger" type="button" disabled={phase === "installing"}
      aria-expanded={open} aria-controls="desktop-update-panel"
      onClick={() => {
        setOpen(true);
        if (!["available", "ready", "downloading", "verifying", "checking", "installing"].includes(phase)) void check(true);
      }}>
      <RefreshCw size={17} aria-hidden="true" />Check for updates
      {update && <span className="desktop-update-dot" aria-label="Update available" />}
    </button>
    {status && <small className="desktop-updates-version">alphagsm-desktop {status.currentVersion}</small>}
    {open && createPortal(<section id="desktop-update-panel" className="desktop-update-panel" role="region" aria-label="Desktop updates">
      <p className="eyebrow">alphagsm-desktop · {status?.currentVersion ?? "Application updates"}</p>
      <h2>{update ? `Update available: ${update.version}` : "Desktop updates"}</h2>
      {phase === "checking" && <p role="status">Checking GitHub Releases…</p>}
      {phase === "current" && <p role="status">You’re up to date.</p>}
      {update?.notes && <details className="desktop-update-notes"><summary>Release notes</summary><p>{update.notes}</p></details>}
      {phase === "available" && status?.installationMode === "automatic" && <p>Download the signed update from GitHub, then choose when to restart.</p>}
      {update && status?.installationMode === "manual" && <p>This installation uses a separate package. Download the matching installer from GitHub or use your package manager to upgrade.</p>}
      {phase === "downloading" && <div role="status">
        <p>Downloading update… {percent !== null ? `${percent}%` : ""}</p>
        <progress aria-label="Update download" max={100} value={percent ?? undefined} />
      </div>}
      {phase === "verifying" && <p role="status">Verifying update…</p>}
      {phase === "ready" && <p>Update verified and ready. Restarting the desktop client leaves your game servers running.</p>}
      {phase === "ready" && busyReason && <p role="status">{busyReason}</p>}
      {phase === "installing" && <p role="status">Installing update and restarting…</p>}
      {error && <p role="alert">{error}</p>}
      {update && status?.installationMode === "automatic" && <a className="desktop-update-release-link" href={RELEASES_URL} target="_blank" rel="noreferrer" onClick={event => {
        event.preventDefault();
        void openDesktopReleasePage().catch(cause => setError(message(cause)));
      }}>View release on GitHub ↗</a>}
      <div className="desktop-update-actions">
        {phase === "available" && status?.installationMode === "automatic" && <button className="action-button" type="button" onClick={() => void download()}>Download update</button>}
        {phase === "ready" && <button className="action-button" type="button" disabled={busy} onClick={() => void install()}>Restart to update</button>}
        {phase === "error" && <button className="action-button" type="button" onClick={() => void check(true)}>Try again</button>}
        {(status?.installationMode === "manual" || error) && <a className="action-button action-button-secondary" href={RELEASES_URL} target="_blank" rel="noreferrer" onClick={event => {
          event.preventDefault();
          void openDesktopReleasePage().catch(cause => setError(message(cause)));
        }}>Download from GitHub</a>}
        <button className="action-button action-button-secondary" type="button" disabled={phase === "installing"} onClick={later}>{update ? "Later" : "Close"}</button>
      </div>
    </section>, document.body)}
  </>;
}
