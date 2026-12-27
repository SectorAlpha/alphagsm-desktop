import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { type AppTheme, useAppTheme, useThemeActions } from "../../app/theme";
import { isTauriRuntime } from "../../platform/runtime";
import { inspectDockerStatus, type DockerStatus } from "./dockerStatus";
import { CatalogDestination, DestinationSelect, type CatalogPageProps } from "../servers/CatalogDestination";
import { InstallationFolderSettings } from "../servers/InstallationFolderSettings";
import { openLocalSetupAction } from "../setup/setupApi";
import { getDesktopUpdateStatus } from "../updates/updateApi";
import { CHECK_DESKTOP_UPDATES, readDesktopPreferences, saveDesktopPreferences } from "./desktopPreferences";
import { errorMessage } from "../../platform/errors";
import "./settings.css";

const ignoreFolderChoice = () => undefined;
const message = (failure: unknown) => errorMessage(failure, String(failure));

export function GeneralSettingsPage() { return <CatalogDestination page={Settings} />; }

function Settings({ destination, onDestination, fleet, scenario, local }: CatalogPageProps) {
  const native = isTauriRuntime() && !scenario;
  const theme = useAppTheme();
  const { setTheme } = useThemeActions();
  const nodeId = destination.startsWith("ssh:") ? destination.slice(4) : null;
  const node = nodeId === null ? null : fleet.nodes.find(entry => entry.id === nodeId);
  const machineAvailable = native && (nodeId === null || Boolean(node));
  const [themeBusy, setThemeBusy] = useState(false);
  const [themeError, setThemeError] = useState<string | null>(null);
  async function changeTheme(value: AppTheme) {
    if (themeBusy) return;
    setThemeBusy(true); setThemeError(null);
    try { await setTheme(value); } catch (failure) { setThemeError(message(failure)); }
    finally { setThemeBusy(false); }
  }
  return <section className="panel page-stack general-settings">
    <header><p className="eyebrow">Preferences</p><h2>General settings</h2><p className="panel-copy">Choose where new servers are installed and how the app works for you.</p></header>
    <section className="detail-card page-stack" aria-label="Server access"><h3>Server access</h3><p className="panel-copy">Operate servers shared with you and manage access profiles saved in your system keyring.</p><Link to="/settings/server-access">Manage server access</Link></section>
    <section className="detail-card page-stack" aria-label="Machine settings">
      <h3>Game library</h3><p className="panel-copy">Each machine keeps its own default installation folder. Individual games can use a different folder during installation.</p>
      {native && <DestinationSelect destination={destination} onDestination={onDestination} fleet={fleet} />}
      {!native ? <p className="status-banner">Open the desktop app outside preview to change installation folders, check Docker, or manage desktop updates.</p> : <>
        {fleet.loading && <p role="status">Loading machine settings…</p>}
        {fleet.error && <p role="alert">{fleet.error} <button className="action-button action-button-secondary" type="button" onClick={() => void fleet.refresh()}>Retry machines</button></p>}
        {nodeId !== null && !node && !fleet.loading && <p role="alert">The selected machine is unavailable. Choose another machine or <Link to="/nodes">review your machines</Link>.</p>}
        {machineAvailable && <InstallationFolderSettings nodeId={nodeId} serverId="" enabled disabled={false} libraryOnly onChange={ignoreFolderChoice} />}
      </>}
    </section>
    <section className="detail-card page-stack" aria-label="Appearance">
      <h3>Appearance</h3><label className="form-field"><span>Colour theme</span><select className="fleet-card-select-input" value={theme} disabled={themeBusy} onChange={event => void changeTheme(event.target.value as AppTheme)}><option value="dark">Dark</option><option value="light">Light</option></select></label>
      {themeError && <p role="alert">{themeError}</p>}
    </section>
    <UpdateSettings enabled={native} />
    {native && nodeId !== null ? <section className="detail-card page-stack" aria-label="Docker"><h3>Docker</h3><p className="panel-copy">Remote runtime configuration is separate for each machine. This page does not check or change the remote Docker engine.</p><Link to="/nodes">Manage machines</Link></section>
      : <DockerSettings enabled={native} runtime={local?.environment?.runtimeBackend} />}
  </section>;
}

function UpdateSettings({ enabled }: { enabled: boolean }) {
  const [automatic, setAutomatic] = useState(() => readDesktopPreferences().automaticUpdates);
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, retry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setError(null);
    void getDesktopUpdateStatus().then(status => { if (active) setVersion(status.currentVersion); })
      .catch(failure => { if (active) setError(message(failure)); });
    return () => { active = false; };
  }, [enabled, revision]);
  async function save(value: boolean) {
    if (!enabled || saving) return;
    setSaving(true); setError(null);
    try { await saveDesktopPreferences({ automaticUpdates: value }); setAutomatic(value); }
    catch (failure) { setError(message(failure)); }
    finally { setSaving(false); }
  }
  return <section className="detail-card page-stack" aria-label="App updates">
    <h3>App updates</h3><p className="panel-copy">Automatic checks look for a new release. You choose when to download and restart.</p>
    <label className="checkbox-row"><input type="checkbox" checked={automatic} disabled={!enabled || saving} onChange={event => void save(event.target.checked)} /><span>Automatically check for updates</span></label>
    {enabled && <p className="install-hint">{version ? `Installed version: ${version}` : "Reading installed version…"}</p>}
    <div className="button-row"><button className="action-button action-button-secondary" type="button" disabled={!enabled || saving} onClick={() => window.dispatchEvent(new CustomEvent(CHECK_DESKTOP_UPDATES))}>Check for updates</button>
      {error && !version && <button className="action-button action-button-secondary" type="button" onClick={() => retry(value => value + 1)}>Retry version check</button>}</div>
    {error && <p role="alert">{error}</p>}
  </section>;
}

function DockerSettings({ enabled, runtime }: { enabled: boolean; runtime?: string }) {
  const [report, setReport] = useState<DockerStatus | null>(null);
  const [checking, setChecking] = useState(enabled);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, retry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setChecking(true); setError(null); setReport(null);
    void inspectDockerStatus().then(value => { if (active) setReport(value); })
      .catch(failure => { if (active) setError(message(failure)); }).finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [enabled, revision]);
  async function openAction(action: "dockerInstaller" | "startDocker") {
    if (!enabled || opening || checking) return;
    setOpening(true); setError(null);
    try { setNotice(await openLocalSetupAction(action)); }
    catch (failure) { setError(message(failure)); }
    finally { setOpening(false); }
  }
  return <section className="detail-card page-stack" aria-label="Docker">
    <h3>Docker</h3><p className="panel-copy">Docker can run supported game servers in containers. Setting it up does not move existing servers or change their runtime.</p>
    {enabled && <>
      {checking ? <p role="status">Checking Docker…</p> : <>
        <p className="install-hint">Configured runtime: {runtime === "docker" ? "Docker" : runtime === "subprocess" ? "Direct on this computer" : "Not yet configured"}</p>
        {report && <p className={report.engineState === "running" ? "status-banner" : "status-banner status-banner-warning"}>{report.message}</p>}
        {!error && !report && <p className="install-hint">Docker status is not available yet. Try checking again.</p>}
      </>}
      <div className="button-row"><Link className="action-button action-button-secondary" to="/setup">Set up this computer</Link>{report && !report.cliAvailable && <button className="action-button action-button-secondary" type="button" disabled={checking || opening} onClick={() => void openAction("dockerInstaller")}>Get Docker</button>}{report?.cliAvailable && report.engineState !== "running" && <button className="action-button action-button-secondary" type="button" disabled={checking || opening} onClick={() => void openAction("startDocker")}>Start Docker</button>}<button className="action-button action-button-secondary" type="button" disabled={checking || opening} onClick={() => retry(value => value + 1)}>Recheck Docker</button></div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      <p className="install-hint"><Link to="/config">Advanced runtime settings</Link> let you review the AlphaGSM backend before changing it.</p>
    </>}
  </section>;
}
