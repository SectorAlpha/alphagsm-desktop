import { useEffect, useRef, useState } from "react";
import { JobTimeline } from "../../components/JobTimeline";
import { useJobStream, useSharedJobs } from "../jobs/useJobStream";
import { inspectWindowsTerrariaSetup, installWindowsTerrariaPrerequisite, type WindowsTerrariaRequirementId, type WindowsTerrariaSetupReport } from "./windowsTerrariaApi";
import "./WindowsTerrariaSetup.css";

const jobCommand = "install-prerequisite";
const jobName = "Terraria Windows support";
const requiredPackages: readonly WindowsTerrariaRequirementId[] = ["vc2010-sp1-x86", "directx-june2010-x86", "xna-framework40-x86"];
const requirementStatus = { ready: "Ready", missing: "Needs installation", unavailable: "Needs attention", "restart-required": "Restart Windows" };
type Props = { moduleId: string; disabled?: boolean; onReady?: (ready: boolean) => void };

export function isWindowsTerrariaModule(moduleId: string | null | undefined): boolean {
  return ["terraria.vanilla", "terraria"].includes(moduleId?.toLowerCase() ?? "");
}

export function TerrariaWindowsRequirement({ moduleId }: { moduleId: string }) {
  if (!isWindowsTerrariaModule(moduleId)) return null;
  return <section className="detail-card page-stack" aria-label="Terraria Windows requirement">
    <h3>Terraria on Windows</h3>
    <p className="panel-copy">Windows hosting needs Microsoft Visual C++ 2010 SP1 (x86), DirectX June 2010 (x86) and Microsoft XNA Framework 4.0 Refresh (x86). AlphaGSM Desktop checks these support packages and guides you through Microsoft’s installers before you create or start a world.</p>
  </section>;
}

export function WindowsTerrariaSetup(props: Props) {
  return isWindowsTerrariaModule(props.moduleId) ? <LiveWindowsTerrariaSetup key={props.moduleId} {...props} /> : null;
}

function LiveWindowsTerrariaSetup({ moduleId, disabled = false, onReady }: Props) {
  const [report, setReport] = useState<WindowsTerrariaSetupReport | null>(null);
  const [checkedModule, setCheckedModule] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [checkFailed, setCheckFailed] = useState(false);
  const [launchFailed, setLaunchFailed] = useState(false);
  const [starting, setStarting] = useState(false);
  const [neededSupport, setNeededSupport] = useState(false);
  const [revision, refresh] = useState(0);
  const pending = useRef(false);
  const mounted = useRef(true);
  const { startJob } = useJobStream();
  const { jobs } = useSharedJobs();
  const job = jobs.find((entry) => entry.command === jobCommand && entry.serverName === jobName && entry.target?.transport === "local");
  const installing = starting || job?.status === "running" || job?.status === "queued";
  const nextRequirement = report?.requirements.find((entry) => entry.status !== "ready");
  const ready = checkedModule === moduleId && !checking && !checkFailed && !installing
    && Boolean(report && (!report.applicable || (report.status === "ready" && report.requirements.every((entry) => entry.status === "ready"))));

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setChecking(true); setCheckFailed(false); setCheckedModule(null);
    void inspectWindowsTerrariaSetup(moduleId).then((result) => {
      if (!active) return;
      if (!result || result.prerequisiteId !== "terraria-windows" || !Array.isArray(result.requirements)) throw new Error("Unsupported support report");
      if (result.applicable) {
        const reportedPackages = new Set(result.requirements.map((entry) => entry.id));
        if (result.requirements.length !== requiredPackages.length || reportedPackages.size !== requiredPackages.length
          || requiredPackages.some((id) => !reportedPackages.has(id))) throw new Error("Incomplete support report");
      }
      setReport(result); setCheckedModule(moduleId);
      if (result.applicable && result.status !== "ready") setNeededSupport(true);
    }).catch(() => { if (active) { setCheckFailed(true); setNeededSupport(true); } })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [moduleId, revision, job?.id, job?.status]);
  useEffect(() => { onReady?.(ready); }, [ready, onReady]);

  async function install() {
    if (pending.current || disabled || checking || installing || !report?.canInstall || !nextRequirement
      || (nextRequirement.status !== "missing" && nextRequirement.status !== "unavailable")) return;
    const requirementId = nextRequirement.id;
    pending.current = true; setStarting(true); setLaunchFailed(false);
    try {
      const accepted = await startJob(jobCommand, null, jobName,
        (jobId) => installWindowsTerrariaPrerequisite(jobId, requirementId), { transport: "local" });
      if (!accepted && mounted.current) setLaunchFailed(true);
    } catch { if (mounted.current) setLaunchFailed(true); }
    finally { pending.current = false; if (mounted.current) setStarting(false); }
  }

  function recheck() {
    setChecking(true); setLaunchFailed(false); refresh((value) => value + 1);
  }

  if (report && !report.applicable) return null;
  if (ready && !neededSupport) return null;
  if (!report && checking) return <p role="status" className="panel-copy first-world-warning">Checking server requirements…</p>;
  if (!report) return <section className="windows-terraria-setup" aria-label="Server requirements">
    <h3>Server requirements</h3>
    <p role="alert" className="setup-warning">We couldn’t check this server’s requirements. Check again before starting the server.</p>
    <button className="action-button action-button-secondary" type="button" disabled={disabled || installing} onClick={recheck}>Check support &amp; continue</button>
    {job && <JobTimeline jobs={[job]} />}
  </section>;
  const installationFailed = launchFailed || (job?.status === "failed" && !ready);
  const restartRequired = report.status === "restart-required";
  return <section className={`windows-terraria-setup${ready ? " windows-terraria-ready" : ""}`} aria-label="Terraria Windows support">
    <h3>Terraria’s Windows support</h3>
    <ul className="windows-terraria-checks" aria-label="Microsoft support packages">
      {report.requirements.map((requirement) => <li key={requirement.id}>
        <div><strong>{requirement.name}</strong><span>{requirementStatus[requirement.status]}</span></div>
        <p className="panel-copy">{requirement.message}</p>
      </li>)}
    </ul>
    {ready ? <p role="status">Windows support is ready. You can continue with your server.</p> : <>
      {restartRequired ? <p role="status">{report.message}</p> : <>
        <p className="panel-copy">Terraria needs these Microsoft support packages before its Windows server can start. Install one missing package at a time.</p>
        <p className="panel-copy">Microsoft’s interactive installer asks you to review its license terms. Windows may request administrator permission (UAC) and a restart.</p>
      </>}
      {checking && <p role="status">Checking Terraria’s Windows support…</p>}
      {checkFailed && <p role="alert" className="setup-warning">We couldn’t check Terraria’s Windows support. Check again before starting the server.</p>}
      {report?.status === "unavailable" && <p role="alert" className="setup-warning">{report.message}</p>}
      {report.status === "missing" && <p className="panel-copy">{report.message}</p>}
      {report.canInstall && nextRequirement && <p className="windows-terraria-next">Next package: <strong>{nextRequirement.name}</strong></p>}
      {job?.status === "completed" && report.status === "missing" && <p role="status">Microsoft’s installer has finished. The checks show what still needs attention before Terraria can start.</p>}
      {installationFailed && <p role="alert" className="setup-warning">{launchFailed
        ? "Windows support setup couldn’t start. Check support or try the installer again."
        : "Windows support setup didn’t finish. Review Microsoft’s installation window, then check support or try again."}</p>}
      {installing && <p role="status">Complete Microsoft’s setup window. Finish any requested restart, then reopen this app and check support. Follow this action in Downloads &amp; Activity.</p>}
    </>}
    <div className="button-row">
      {!ready && ((report.canInstall && nextRequirement) || installing) && <button className="action-button" type="button"
        disabled={disabled || checking || installing} onClick={() => void install()}>
        {installing ? "Installing Windows support…" : `Install ${nextRequirement?.name ?? "Windows support"}`}
      </button>}
      <button className="action-button action-button-secondary" type="button" disabled={disabled || checking || installing}
        onClick={recheck}>Check support &amp; continue</button>
    </div>
    {report?.officialUrl && <a href={report.officialUrl} target="_blank" rel="noreferrer">Microsoft installation information</a>}
    {job && <JobTimeline jobs={[job]} />}
  </section>;
}
