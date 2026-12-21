import { useServerTelemetry } from "./useServerTelemetry";
import { serverIdentity } from "./serverTargets";
import type { TelemetryTarget } from "./serverTelemetry";

export function ServerTelemetryPanel({ target, enabled = true }: { target: TelemetryTarget; enabled?: boolean }) {
  const { byId, refresh } = useServerTelemetry([target], enabled);
  const current = byId[serverIdentity(target.source, target.id)];
  const state = current?.state ?? "checking";
  const label = state === "online" ? "Online" : state === "offline" ? "Offline"
    : state === "unavailable" ? "Unavailable" : "Checking server…";
  return <section className="server-live-status" aria-label="Live server status">
    <div className="button-row">
      <strong className={`library-status-${state}`} role="status">{label}</strong>
      {state === "unavailable" && current?.runtimeRunning && <span>Runtime running</span>}
      {state === "online" && <>
        <span>{current?.playerCount != null
          ? `${current.playerCount}${current.maxPlayers != null ? ` / ${current.maxPlayers}` : ""} players`
          : "Player count unavailable"}</span>
        <span>{current?.map || "Map unavailable"}</span>
      </>}
      <button type="button" className="action-button action-button-secondary" onClick={() => void refresh()}>Check status</button>
    </div>
    {current?.error && <p className="panel-copy">{current.error}</p>}
    {current?.checkedAt ? <p className="panel-copy">Checked {new Date(current.checkedAt).toLocaleTimeString()} · Updates every 30 seconds</p> : null}
  </section>;
}
