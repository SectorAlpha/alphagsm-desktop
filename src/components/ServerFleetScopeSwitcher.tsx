import type { ServerFleetScope } from "../platform/serverFleetScope";

type ServerFleetScopeSwitcherProps = {
  scope: ServerFleetScope;
  onChange: (scope: ServerFleetScope) => void;
  remoteSelectable: boolean;
};

export function ServerFleetScopeSwitcher({
  scope,
  onChange,
  remoteSelectable,
}: ServerFleetScopeSwitcherProps) {
  return (
    <div className="page-stack">
      <div className="button-row" aria-label="Server fleet scope">
        <button
          aria-pressed={scope === "local"}
          className={scope === "local" ? "action-button" : "action-button action-button-secondary"}
          onClick={() => onChange("local")}
          type="button"
        >
          Local desktop
        </button>
        <button
          aria-pressed={scope === "remote"}
          className={scope === "remote" ? "action-button" : "action-button action-button-secondary"}
          disabled={!remoteSelectable}
          onClick={() => onChange("remote")}
          type="button"
        >
          Remote controller
        </button>
      </div>

      <p className="panel-copy">
        {scope === "remote"
          ? "Remote fleet records become the primary selection surface, while local servers remain available below."
          : "Local AlphaGSM servers remain the primary selection surface, while remote controller inventory stays available when configured."}
      </p>

      {!remoteSelectable ? (
        <p className="panel-copy">
          Remote scope becomes selectable once alphagsm-controller is configured for this desktop app.
        </p>
      ) : null}
    </div>
  );
}