import "./ServerJoinPanel.css";
import { useState } from "react";
import type { ServerConnectionReport } from "./serverConnection";

export function ServerJoinPanel({ report, startRequested = false, onCheck, checking = false, moduleId, error, onLogs }: {
  report: ServerConnectionReport | null;
  startRequested?: boolean;
  onCheck: () => Promise<void>;
  checking?: boolean;
  moduleId?: string | null;
  error?: string | null;
  onLogs?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [audience, setAudience] = useState<"local" | "lan">("local");
  const running = report?.runtimeStatus === "running";
  const address = running ? (audience === "local" ? report.localAddress : report.lanAddress) : null;
  const sourceGame = moduleId && ["tf2", "teamfortress2", "counterstrike2", "cs2server", "l4d2server", "gmodserver"].includes(moduleId);
  async function copy() {
    if (!address) return;
    try { await navigator.clipboard.writeText(address); setCopied(true); setCopyError(null); }
    catch { setCopyError("Copy is unavailable. Select the address above to copy it."); }
  }
  return <section className="detail-card page-stack server-join-panel" aria-label="Start and join">
    <h3>Start & join</h3>
    <p role="status">{running ? "Server running" : report?.runtimeStatus === "stopped" ? "Server stopped" : startRequested ? "Start requested. Waiting for a verified running state." : "Running state has not been verified."}</p>
    {report?.message && <p className="panel-copy">{report.message}</p>}
    {running && <>
      <label className="form-field"><span>Connection audience</span><select value={audience} onChange={(event) => { setAudience(event.target.value as "local" | "lan"); setCopied(false); }}><option value="local">On this computer</option><option value="lan">On your local network</option></select></label>
      {address ? <>
        <code>{address}</code>
        {audience === "lan" && <p className="panel-copy">The other device must be on the same local network. This computer's network address is known; access from that device has not been tested.</p>}
        <p className="panel-copy">{sourceGame ? `In the game's developer console, enter: connect ${address}` : "Open the game's multiplayer or direct connection screen and paste this address."}</p>
        <button className="action-button" type="button" onClick={() => void copy()}>Copy connection address</button>
        {copied && <p role="status">Connection address copied.</p>}
        {copyError && <p role="alert">{copyError}</p>}
      </> : <p className="panel-copy">{audience === "lan" ? "A local network address has not been verified. Check this computer's network address before sharing." : "The game connection port is unknown. Check connection again or review the server's port settings."}</p>}
      {!report.externallyVerified && <p className="panel-copy">Public reachability has not been verified. Local runtime checks do not confirm access through a firewall or router.</p>}
    </>}
    {error && <p className="status-banner status-banner-error" role="alert">{error}</p>}
    <div className="button-row"><button className="action-button action-button-secondary" type="button" disabled={checking} onClick={() => void onCheck()}>{checking ? "Checking connection..." : "Check connection"}</button>
      {(error || report?.runtimeStatus !== "running") && onLogs && <button className="action-button action-button-secondary" type="button" onClick={onLogs}>View server logs</button>}
    </div>
  </section>;
}
