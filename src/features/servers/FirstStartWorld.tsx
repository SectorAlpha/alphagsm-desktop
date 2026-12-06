import { useEffect, useRef, useState } from "react";
import { JobTimeline } from "../../components/JobTimeline";
import { useJobStream } from "../jobs/useJobStream";
import { inspectLocalFirstStart, startLocalWorld, type FirstStartReport } from "./firstStartApi";
import { isWindowsTerrariaModule, WindowsTerrariaSetup } from "../setup/WindowsTerrariaSetup";
import "./FirstStartWorld.css";

const sizes = { 1: "Small", 2: "Medium", 3: "Large" } as const;
export function FirstStartWorld({ serverId, serverName, onStarted, onStart, disabled = false }: {
  serverId: string; serverName?: string; onStarted: () => void; onStart?: () => void; disabled?: boolean;
}) {
  const [report, setReport] = useState<FirstStartReport | null>(null);
  const [supportReady, setSupportReady] = useState(false);
  const [checkedId, setCheckedId] = useState<string | null>(null);
  const [phase, setPhase] = useState<"choose" | "review" | "working" | "done" | null>(null);
  const [worldName, setWorldName] = useState("");
  const [worldSize, setWorldSize] = useState<1 | 2 | 3>(1);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [operation, setOperation] = useState<{ id: string; generation: number } | null>(null);
  const finishedOperation = useRef<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const target = useRef(serverId);
  const generation = useRef(0);
  target.current = serverId;
  const { state, startJob } = useJobStream();
  useEffect(() => {
    generation.current++;
    let active = true;
    pending.current = false; finishedOperation.current = null; setOperation(null); setLaunching(false); setReport(null); setSupportReady(false); setCheckedId(null); setError(null); setPhase(null);
    void inspectLocalFirstStart(serverId).then((result) => { if (active) setReport(result); })
      .catch(() => { /* Modules without a guided world contract retain ordinary Start. */ })
      .finally(() => { if (active) setCheckedId(serverId); });
    return () => { active = false; generation.current++; };
  }, [serverId]);
  const open = phase !== null;
  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    if (typeof element.showModal === "function") element.showModal(); else element.setAttribute("open", "");
    return () => { if (typeof element.close === "function") element.close(); };
  }, [open]);
  useEffect(() => {
    const job = state.job;
    if (!operation || !job || job.id !== operation.id || job.serverId !== serverId || operation.generation !== generation.current || finishedOperation.current === job.id || !["completed", "failed"].includes(job.status)) return;
    finishedOperation.current = job.id; pending.current = false; setLaunching(false);
    const captured = serverId;
    const request = operation.generation;
    const isCurrent = () => target.current === captured && generation.current === request;
    setPhase((previous) => previous === null ? null : job.status === "completed" ? "done" : "review");
    void inspectLocalFirstStart(captured).then((next) => { if (isCurrent()) setReport(next); })
      .catch(() => { if (isCurrent()) setReport(null); })
      .finally(() => { if (isCurrent() && job.status === "completed") onStarted(); });
  }, [operation, state.job, serverId, onStarted]);
  const current = report?.serverId === serverId ? report : null;
  const requiresSupport = isWindowsTerrariaModule(current?.moduleId);
  const canStart = !requiresSupport || supportReady;
  const busy = launching || (state.isRunning && state.job?.serverId === serverId);
  const validName = worldName.trim().length > 0 && [...worldName].length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(worldName);
  function begin() {
    setWorldName(current?.worldName || serverName || serverId);
    setWorldSize(current?.worldSize && current.worldSize in sizes ? current.worldSize : 1);
    setError(null); setPhase("choose");
  }
  async function create() {
    if (pending.current || disabled || !canStart || !current?.canCreateWorld || !validName) return;
    const captured = serverId;
    const request = generation.current;
    const isCurrent = () => target.current === captured && generation.current === request;
    pending.current = true; setLaunching(true); setError(null); setPhase("working");
    let accepted = false;
    try {
      const id = await startJob("start", captured, serverName, (jobId) => startLocalWorld(jobId, captured, { worldName: worldName.trim(), worldSize }), { transport: "local" });
      if (isCurrent()) {
        if (id) { accepted = true; setOperation({id, generation:request}); }
        else { setError("Another operation is already active. Follow it in Downloads & Activity."); setPhase("review"); }
      }
    } catch { if (isCurrent()) { setError("The world could not be started. Check Downloads & Activity and retry."); setPhase("review"); } }
    finally { if (isCurrent()) { if (!accepted) pending.current = false; setLaunching(false); setCheckedId(captured); } }
  }
  return <>
    {requiresSupport && checkedId === serverId && <WindowsTerrariaSetup key={`${serverId}:${current?.moduleId}`}
      moduleId={current?.moduleId ?? ""} disabled={disabled || busy} onReady={setSupportReady} />}
    <button type="button" className="action-button" disabled={disabled || busy || !canStart || checkedId !== serverId || current?.legacyWorldDetected}
      onClick={() => { if (current?.canCreateWorld) begin(); else onStart?.(); }}>
      {busy ? "Creating world…" : current?.canCreateWorld ? "Set up world" : "Start"}
    </button>
    {current?.legacyWorldDetected && <p role="status" className="panel-copy first-world-warning">{current.message}</p>}
    {open && <dialog ref={dialog} className="first-world-dialog" aria-labelledby="first-world-title" onCancel={() => setPhase(null)}>
      <div className="page-stack">
        <p className="eyebrow">{serverName || serverId} · First world</p>
        <h2 id="first-world-title">{phase === "choose" ? "Create your world" : phase === "review" ? "Ready to create?" : phase === "working" ? "Creating your world" : "Your world is ready"}</h2>
        {phase === "choose" && <>
          <p className="panel-copy">Choose the world your players will share. You can create another server later for a different adventure.</p>
          <label className="form-field"><span>World name</span><input autoFocus value={worldName} maxLength={80} onChange={(event) => setWorldName(event.target.value)} /></label>
          <label className="form-field"><span>World size</span><select value={worldSize} onChange={(event) => setWorldSize(Number(event.target.value) as 1 | 2 | 3)}>
            <option value="1">Small — quick to explore</option><option value="2">Medium — more room to adventure</option><option value="3">Large — a longer journey</option>
          </select></label>
          <p className="panel-copy">Larger worlds take longer to generate and explore. Small is a good starting point for a first server.</p>
          <button className="action-button" type="button" disabled={!validName || !canStart} onClick={() => setPhase("review")}>Review world</button>
        </>}
        {phase === "review" && <>
          <dl><dt>World name</dt><dd>{worldName}</dd><dt>World size</dt><dd>{sizes[worldSize]}</dd></dl>
          <p className="panel-copy">Difficulty and seed use this game's defaults.</p>
          <p className="panel-copy">We’ll save these choices, generate and save the first world, then start the server. Existing worlds are preserved.</p>
          {current && !current.canCreateWorld && <p role="status">{current.message} Close this guide to use Start.</p>}
          <div className="button-row"><button className="action-button action-button-secondary" type="button" disabled={busy} onClick={() => setPhase("choose")}>Back</button>
          <button className="action-button" type="button" disabled={busy || !canStart || !validName || !current?.canCreateWorld} onClick={() => void create()}>Create world & start</button></div>
        </>}
        {phase === "working" && <p role="status">World generation can take several minutes. You can keep browsing and follow this in Downloads & Activity.</p>}
        {state.job?.serverId === serverId && <JobTimeline jobs={[state.job]} />}
        {(error || state.error) && <p role="alert">{error ?? state.error}</p>}
        {phase === "done" && <><p>Your world was saved and the server started. Continue to copy the address, then check it by joining in Terraria.</p><button className="action-button" type="button" onClick={() => { setPhase(null); onStarted(); }}>Continue to joining</button></>}
        <button className="action-button action-button-secondary" type="button" onClick={() => setPhase(null)}>{phase === "working" ? "Keep browsing" : "Close"}</button>
      </div>
    </dialog>}
  </>;
}
