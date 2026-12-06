import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Check, CircleDashed, CircleHelp, Download, ExternalLink, Monitor, RefreshCw } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { isTauriRuntime } from "../../platform/runtime";
import { JobTimeline } from "../../components/JobTimeline";
import { useScreenshotScenario } from "../demo/scenarios";
import { inspectLocalSetup, type LocalSetupReport, type SetupCheck } from "../local/api";
import { setUpComputer, useSetupSession } from "./setupSession";
import { readSetupDraft } from "./setupDraft";
import { openLocalSetupAction } from "./setupApi";
import { nextSetupStep } from "./nextSetupStep";
import { GuidedSetupSteps } from "./GuidedSetupSteps";
import { WindowsDockerSetup } from "./WindowsDockerSetup";
import { WindowsTerrariaSetup } from "./WindowsTerrariaSetup";
import "./setup.css";

const checkNames: Record<SetupCheck["id"], string> = {
  host: "This computer", runtime: "Game server software", backend: "Server runtime",
  storage: "Room for your server", catalog: "Available games", game: "Selected game",
};

function LiveComputerSetup({ game }: { game: string | null }) {
  const { job, status, details } = useSetupSession();
  const [report, setReport] = useState<LocalSetupReport | null>(null);
  const [checkedGame, setCheckedGame] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [revision, refresh] = useState(0);
  const [checking, setChecking] = useState(true);
  const [dockerPlatform, setDockerPlatform] = useState<"windows" | "other" | null>(null);
  const recheckDocker = useCallback(() => refresh((value) => value + 1), []);
  const installing = status === "installing";
  const updating = installing && report?.toolsUpdateAvailable === true;
  const terminal = job?.status;
  useEffect(() => {
    let active = true;
    if (installing) return;
    setChecking(true);
    void inspectLocalSetup(game ?? undefined).then((result) => {
      if (active) { setReport(result); setCheckedGame(game); setError(""); }
    }).catch((failure) => {
      if (active) { setReport(null); setError(String(failure)); }
    }).finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [game, revision, installing, terminal]);

  const action = nextSetupStep(report?.checks ?? []);
  const ready = checkedGame === game && !checking && (!installing || updating) && action === "continue";
  const params = new URLSearchParams();
  if (report?.moduleId) params.set("module", report.moduleId);
  const next = (report?.moduleId ? "/servers/create" : "/games") + (params.size ? `?${params}` : "");
  const canPrepare = checkedGame === game && !checking && !installing && action === "prepareRuntime";
  const canUpdate = checkedGame === game && !checking && !installing && report?.toolsUpdateAvailable === true;
  const needsBackend = action === "openBackendInstaller" || action === "startBackend";
  const diagnostic = [error, details].filter(Boolean).join("\n");

  return <section className="computer-setup" aria-labelledby="computer-setup-title">
    <GuidedSetupSteps current="prepare" />
    <header className="setup-heading"><Monitor aria-hidden="true" size={29} />
      <h1 id="computer-setup-title">Set up this computer</h1>
      <p role="status">{updating ? "Updating your server tools. You can keep managing your servers."
        : installing ? "Preparing your server software. You can keep browsing while this runs."
        : checking ? "Checking what your computer needs…"
        : ready ? "Your computer is ready. Choose a game and we’ll take care of the download."
        : "We’ll check your computer and prepare the software your game needs."}</p>
    </header>
    <div className="setup-card">
      <h2>What you need</h2>
      <ul className="setup-checks">
        {(report?.checks ?? []).map((check) => <CheckRow key={check.id} check={check} />)}
      </ul>
      {error && <p className="setup-warning" role="alert">The computer check couldn’t finish. Check again or open the details below.</p>}
      {status === "failed" && !ready && !report?.toolsUpdateAvailable && <p className="setup-warning" role="alert">Setup stopped before it finished. Check the details, then retry the step that needs attention.</p>}
      {status === "failed" && canUpdate && <p className="setup-warning" role="alert">Server tools could not be updated. Review the details and try the update again.</p>}
      <div className="setup-actions">
        {ready && <Link className="action-button" to={next}>{report?.moduleId ? "Continue with selected game" : "Browse games"}<ArrowRight size={16} aria-hidden="true" /></Link>}
        {canUpdate && <button className="action-button action-button-secondary" type="button"
          onClick={() => void setUpComputer()}><Download size={17} aria-hidden="true" />Update server tools</button>}
        {((canPrepare && !canUpdate) || installing) && <button className="action-button" type="button" disabled={installing}
          onClick={() => void setUpComputer()}><Download size={17} aria-hidden="true" />
          {updating ? "Updating server tools…" : installing ? "Setting up…" : status === "failed" ? "Retry setup" : "Set up this computer"}</button>}
        {needsBackend && dockerPlatform !== "windows" && <button className="action-button action-button-secondary" type="button" onClick={() => {
          setActionMessage("");
          void openLocalSetupAction(action === "startBackend" ? "startDocker" : "dockerInstaller")
            .then(setActionMessage).catch((failure) => setActionMessage(String(failure)));
        }}>{action === "startBackend" ? "Start Docker" : "Get Docker"}<ExternalLink size={14} aria-hidden="true" /></button>}
        {action === "chooseLocation" && <Link to="/config">Review storage settings</Link>}
        {!installing && <button className="setup-check-again" type="button" onClick={() => refresh((n) => n + 1)} disabled={checking}>
          <RefreshCw size={15} aria-hidden="true" />Check again</button>}
      </div>
      {actionMessage && <p role="status">{actionMessage}</p>}
      {ready && report?.moduleId && <WindowsTerrariaSetup moduleId={report.moduleId} disabled={installing} />}
      <WindowsDockerSetup optional={!needsBackend} onRecheck={recheckDocker} onPlatform={setDockerPlatform} />
      {needsBackend && dockerPlatform !== "windows" && <p className="setup-footnote">Docker may ask for permission through your operating system.</p>}
      {job && <JobTimeline jobs={[job]} />}
      {diagnostic && <details className="setup-details"><summary>Setup details</summary><pre>{diagnostic}</pre></details>}
    </div>
  </section>;
}

function CheckRow({ check }: { check: SetupCheck }) {
  const done = check.state === "ready";
  const attention = check.state === "needsUser" || check.state === "unavailable";
  const Icon = done ? Check : attention ? CircleHelp : CircleDashed;
  return <li className={`setup-check setup-check-${done ? "done" : attention ? "attention" : "pending"}`}>
    <span className="setup-check-icon"><Icon size={18} aria-hidden="true" /></span>
    <div><strong>{checkNames[check.id]}</strong><p>{check.message}</p></div>
  </li>;
}

export function SetupPage() {
  const scenario = useScreenshotScenario();
  const [params] = useSearchParams();
  const game = params.get("game") ?? (!scenario ? readSetupDraft("local")?.moduleId ?? null : null);
  if (scenario) {
    const ready = Boolean(scenario.localEnvironmentState.environment?.alphagsmInstalled);
    const next = new URLSearchParams({ scenario: scenario.name });
    if (game && ready) next.set("module", game);
    return <section className="computer-setup">
      <GuidedSetupSteps current="prepare" />
      <header className="setup-heading"><h1>Set up this computer</h1>
        <p>Preview of the guided desktop setup.</p></header>
      <div className="setup-card">
        <CheckRow check={{ id: "runtime", state: ready ? "ready" : "needsInstall", message: ready ? "Game server software is ready." : "Setup will prepare the game server software." }} />
        {ready ? <Link className="action-button" to={`/games?${next}`}>Browse games</Link>
          : <button type="button" className="action-button" disabled>Set up this computer</button>}
        <p className="setup-footnote">Leave preview in the desktop app to prepare your computer.</p>
      </div>
    </section>;
  }
  if (isTauriRuntime()) return <LiveComputerSetup game={game} />;
  return <section className="computer-setup">
    <header className="setup-heading"><Monitor aria-hidden="true" size={29} /><h1>Open the desktop app to set up this computer</h1>
      <p>The desktop app prepares your software and installs your game server here.</p></header>
    <Link className="action-button" to="/games">Browse games <ArrowRight size={16} aria-hidden="true" /></Link>
  </section>;
}
