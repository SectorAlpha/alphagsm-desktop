import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { inspectWindowsDockerSetup, type WindowsDockerSetupReport } from "./windowsDockerApi";
import { openLocalSetupAction } from "./setupApi";

const labels = { windows: "Windows", memory: "Memory", virtualization: "Virtualization", wsl: "Windows Subsystem for Linux", docker: "Docker engine" };

export function WindowsDockerSetup({ onRecheck, onPlatform, optional = false }: {
  onRecheck: () => void;
  onPlatform?: (platform: WindowsDockerSetupReport["platform"]) => void;
  optional?: boolean;
}) {
  const [report, setReport] = useState<WindowsDockerSetupReport | null>(null);
  const [platform, setPlatform] = useState<WindowsDockerSetupReport["platform"] | null>(null);
  const [checking, setChecking] = useState(true);
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState(0);
  const actionBusy = useRef(false);
  const notifyRecheck = useRef(false);
  useEffect(() => {
    let active = true;
    setChecking(true); setFailed(false); setReport(null);
    void inspectWindowsDockerSetup().then((result) => {
      if (!active) return;
      setReport(result); setPlatform(result.platform); onPlatform?.(result.platform);
      if (notifyRecheck.current) { notifyRecheck.current = false; onRecheck(); }
    }).catch(() => { if (active) setFailed(true); }).finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [revision, onPlatform, onRecheck]);

  async function open(action: Parameters<typeof openLocalSetupAction>[0]) {
    if (actionBusy.current) return;
    actionBusy.current = true; setOpening(true); setMessage("");
    try { setMessage(await openLocalSetupAction(action)); }
    catch { setMessage("The setup window could not open. Use Docker's official installation instructions, then recheck Docker."); }
    finally { actionBusy.current = false; setOpening(false); }
  }

  if (platform === "other" || (optional && platform !== "windows")) return null;
  const ready = report?.engineStatus === "linux";
  const unsupported = report?.checks.some((check) => check.id === "windows" && check.state === "unavailable");
  const content = <section className="page-stack windows-docker-setup" aria-label="Windows Docker setup">
    <h3>Set up Docker on Windows</h3>
    {optional && <p className="panel-copy">This computer keeps its current runtime. Docker is optional until you choose it in <Link to="/config">Runtime settings</Link>.</p>}
    <p className="panel-copy">Docker runs supported Linux game servers on this computer. Complete the steps below, then return here to check the engine.</p>
    {checking && <p role="status">Checking Windows and Docker…</p>}
    {failed && <p className="setup-warning" role="alert">Docker checks could not finish. Recheck Docker or use the official setup instructions.</p>}
    {report && <ul className="setup-checks">{report.checks.map((check) => <li key={check.id} className="setup-check">
      <div><strong>{labels[check.id]}</strong><p>{check.message}</p></div>
    </li>)}</ul>}
    {ready ? <p role="status">The Linux container engine is ready. Computer setup is checking the selected game before you continue.</p>
      : <ol className="setup-docker-steps">
        <li>Review Windows, WSL and virtualization above. Unknown checks need review; they do not prove a feature is disabled.</li>
        <li>Open Docker's download page and run its interactive installer. Choose the WSL 2 backend when offered.</li>
        <li>Open Docker Desktop and review the terms in Docker's own window. If Windows requests permission or a restart, complete that step there, then reopen this app.</li>
      </ol>}
    {report?.engineStatus === "windows" && <p className="setup-warning" role="alert">Switch to Linux containers in the Docker Desktop menu, then recheck Docker.</p>}
    <div className="setup-actions">
      {!ready && !report?.desktopInstalled && <button className="action-button" type="button" disabled={checking || opening || unsupported} onClick={() => void open("dockerInstaller")}>Download Docker Desktop</button>}
      {report?.desktopInstalled && <button className="action-button action-button-secondary" type="button" disabled={checking || opening} onClick={() => void open("startDocker")}>Open Docker Desktop</button>}
      <button className="action-button action-button-secondary" type="button" disabled={opening} onClick={() => void open("wslGuide")}>Windows setup instructions</button>
      <button className="setup-check-again" type="button" disabled={checking || opening} onClick={() => { notifyRecheck.current = true; setRevision((value) => value + 1); }}>Recheck Docker</button>
    </div>
    {message && <p role="status">{message}</p>}
    <p className="setup-footnote">Docker Desktop has its own license terms; some organizations need a paid subscription. This app does not accept those terms or change Windows features for you.</p>
  </section>;
  return optional ? <details className="setup-details"><summary>Optional Docker setup</summary>{content}</details> : content;
}
