import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ConsolePanel } from "../../components/ConsolePanel";
import { StatCard } from "../../components/StatCard";
import { useAppTheme } from "../../app/theme";
import { useScreenshotScenario } from "../demo/scenarios";
import { readLocalServerModState, runLocalServerModuleCommand, type LocalServerModState } from "../local/api";
import { useLocalEnvironment } from "../local/useLocalEnvironment";
import { isTauriRuntime } from "../../platform/runtime";
import modsCircuit from "../../assets/page-art/mods-circuit-mesh.svg";
import modsCircuitLight from "../../assets/page-art/mods-circuit-mesh-light.svg";
import { errorMessage } from "../../platform/errors";
import { commandFailureHeadline } from "../jobs/jobFailure";

type ModActionState = "idle" | "running" | "done" | "error";

const MOD_ACTIONS = [
  { value: "list", label: "List Mods" },
  { value: "apply", label: "Apply Mods" },
  { value: "cleanup", label: "Cleanup Mods" },
] as const;

type ModAction = (typeof MOD_ACTIONS)[number]["value"];

export function ModsPage() {
  const liveEnvironment = useLocalEnvironment();
  const screenshotScenario = useScreenshotScenario();
  const theme = useAppTheme();
  const { status, environment } =
    screenshotScenario?.localEnvironmentState ?? liveEnvironment;
  const scenarioSearch = screenshotScenario
    ? `?scenario=${encodeURIComponent(screenshotScenario.name)}`
    : "";

  const servers = environment?.servers ?? [];
  const [selectedServerId, setSelectedServerId] = useState<string>("");
  const [modState, setModState] = useState<LocalServerModState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionState, setActionState] = useState<ModActionState>("idle");
  const [actionOutput, setActionOutput] = useState<string[]>([]);
  const [actionError, setActionError] = useState<{ headline: string; detail?: string } | null>(null);

  const effectiveServerId = selectedServerId || servers[0]?.id || "";

  useEffect(() => {
    if (!effectiveServerId) {
      setModState(null);
      return;
    }

    // Use scenario data if available
    if (screenshotScenario?.serverModState?.[effectiveServerId]) {
      setModState(screenshotScenario.serverModState[effectiveServerId] ?? null);
      setLoadError(null);
      return;
    }

    if (!isTauriRuntime()) {
      setModState(null);
      return;
    }

    setLoadError(null);
    readLocalServerModState(effectiveServerId)
      .then((state) => {
        setModState(state);
      })
      .catch((error: unknown) => {
        setLoadError(
          errorMessage(error, "Could not load mod state."),
        );
      });
  }, [effectiveServerId, screenshotScenario]);

  async function handleModAction(action: ModAction) {
    if (!effectiveServerId) return;
    setActionState("running");
    setActionOutput([]);
    setActionError(null);
    try {
      const result = await runLocalServerModuleCommand(effectiveServerId, "mod", [action]);
      const output = `${result.stdout}\n${result.stderr ?? ""}`.split("\n").filter(Boolean);
      setActionOutput(output);
      if (!result.success) {
        const headline = commandFailureHeadline(result, "mod", effectiveServerId);
        const silent = output.length === 0 && result.exitCode !== null;
        setActionError({
          headline: silent ? `${headline} Run Doctor on this server or check the AlphaGSM logs.` : headline,
          detail: result.exitCode === null
            ? `mod ${action} (failed)`
            : `mod ${action} (failed, exit code ${result.exitCode})`,
        });
      }
      setActionState(result.success ? "done" : "error");
    } catch (error) {
      setActionError({ headline: errorMessage(error, "Mod command failed.") });
      setActionState("error");
    }
  }

  const isLocalReady =
    status === "ready" && environment?.supported && environment?.alphagsmInstalled;

  const desiredCount = modState
    ? Object.values(modState.desired as Record<string, unknown[]>).reduce(
        (sum, list) => sum + (Array.isArray(list) ? list.length : 0),
        0,
      )
    : 0;

  const installedCount = Array.isArray(modState?.installed)
    ? (modState.installed as unknown[]).length
    : 0;
  const heroArt = theme === "light" ? modsCircuitLight : modsCircuit;

  return (
    <div className="page-stack">
      <section className="panel">
        <p className="eyebrow">Mods &amp; Plugins</p>
        <h2>Mod Management</h2>
        <p className="panel-copy">
          Inspect and manage server-side mods for local game servers.
          Apply, list, or clean up mods using AlphaGSM's mod system.
        </p>
      </section>

      <section className="module-hero" aria-label="Mods page banner">
        <img
          alt="Circuit mesh illustration for mod management."
          className="module-hero-image"
          src={heroArt}
          style={{ objectPosition: "center center" }}
        />
        <div className="module-hero-overlay">
          <div className="module-brand-row">
            <span className="module-brand-mark module-brand-mark-cyan">MOD</span>
            <span className="module-brand-caption">Plugin System</span>
          </div>
          <p className="eyebrow">Server Extensions</p>
          <h3>Mods &amp; Plugins</h3>
          <p className="panel-copy">
            Manage curated, URL, and workshop mods for each local server.
          </p>
        </div>
        <p className="module-hero-credit">First-party operations artwork stored in this repository.</p>
      </section>

      <section className="panel page-stack">
        <div className="stats-grid">
          <StatCard
            label="Servers"
            value={servers.length}
            detail="With mod support"
            tone="default"
          />
          <StatCard
            label="Desired Mods"
            value={desiredCount}
            detail={effectiveServerId ? `For ${effectiveServerId}` : "Select a server"}
            tone="default"
          />
          <StatCard
            label="Installed Mods"
            value={installedCount}
            detail={modState?.supportsMod ? "Mod system active" : "No mod support"}
            tone={installedCount > 0 ? "success" : "default"}
          />
        </div>

        {!isLocalReady && !screenshotScenario ? (
          <p className="panel-copy" style={{ color: "var(--warn)" }}>
            {status === "loading"
              ? "Detecting local AlphaGSM environment…"
              : "Local AlphaGSM is not available. Mod management requires the desktop app with AlphaGSM installed."}
          </p>
        ) : servers.length === 0 ? (
          <p className="panel-copy">
            No local servers found.{" "}
            <Link className="action-button action-button-secondary" to={`/servers/create${scenarioSearch}`}>
              Create a Server
            </Link>
          </p>
        ) : (
          <>
            <div className="config-editor-row">
              <label className="config-editor-label" htmlFor="mods-server-select">
                Server
              </label>
              <select
                className="fleet-card-select-input"
                id="mods-server-select"
                onChange={(e) => {
                  setSelectedServerId(e.target.value);
                  setActionOutput([]);
                  setActionState("idle");
                  setActionError(null);
                }}
                value={effectiveServerId}
              >
                {servers.map((server) => (
                  <option key={server.id} value={server.id}>
                    {server.id}
                  </option>
                ))}
              </select>
            </div>

            {loadError ? (
              <p className="panel-copy" style={{ color: "var(--warn)" }}>
                {loadError}
              </p>
            ) : null}

            {modState ? (
              <div className="page-stack">
                <div className="panel page-stack" style={{ gap: "0.5rem" }}>
                  <p className="eyebrow">Mod State — {modState.serverId}</p>
                  <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
                    <span className="pill">
                      {modState.supportsMod ? "Mod supported" : "No mod support"}
                    </span>
                    <span className="pill">
                      {modState.enabled ? "Enabled" : "Disabled"}
                    </span>
                    {modState.autoapply ? <span className="pill">Auto-apply on</span> : null}
                    {modState.lastApply ? (
                      <span className="pill">Last apply: {modState.lastApply}</span>
                    ) : null}
                  </div>
                  {modState.errors.length > 0 ? (
                    <ul style={{ color: "var(--warn)", paddingLeft: "1.25rem" }}>
                      {modState.errors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>

                {modState.supportsMod ? (
                  <div className="action-row">
                    {MOD_ACTIONS.map(({ value, label }) => (
                      <button
                        key={value}
                        className="action-button action-button-secondary"
                        disabled={actionState === "running" || !isTauriRuntime()}
                        onClick={() => void handleModAction(value)}
                        type="button"
                      >
                        {actionState === "running" ? `${label}…` : label}
                      </button>
                    ))}
                  </div>
                ) : null}

                {actionState === "error" && actionError ? (
                  <div className="status-banner status-banner-error" role="alert">
                    {actionError.headline}
                  </div>
                ) : null}

                {actionState === "error" && actionError?.detail ? (
                  <p className="panel-copy">{actionError.detail}</p>
                ) : null}

                {actionOutput.length > 0 ? (
                  <ConsolePanel
                    output={actionOutput.join("\n")}
                    connected={false}
                  />
                ) : null}
              </div>
            ) : !loadError && isTauriRuntime() ? (
              <p className="panel-copy">Loading mod state for {effectiveServerId}…</p>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
