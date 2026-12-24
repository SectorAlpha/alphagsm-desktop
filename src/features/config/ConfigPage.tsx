import { startTransition, useEffect, useState } from "react";
import { useScreenshotScenario } from "../demo/scenarios";
import { useAppTheme } from "../../app/theme";
import {
  readLocalConfig,
  writeLocalConfig,
  type LocalConfigFile,
  type LocalConfigScope,
} from "../local/api";
import { useLocalEnvironment } from "../local/useLocalEnvironment";
import configSignalSchematic from "../../assets/page-art/config-signal-schematic.svg";
import configSignalSchematicLight from "../../assets/page-art/config-signal-schematic-light.svg";
import { errorMessage } from "../../platform/errors";

const CONFIG_SCOPES: LocalConfigScope[] = ["user", "system"];

function getScopeLabel(scope: LocalConfigScope) {
  return scope === "user" ? "User config" : "System config";
}

export function ConfigPage() {
  const liveEnvironment = useLocalEnvironment();
  const screenshotScenario = useScreenshotScenario();
  const theme = useAppTheme();
  const { status, environment, error: environmentError } =
    screenshotScenario?.localEnvironmentState ?? liveEnvironment;
  const [selectedScope, setSelectedScope] = useState<LocalConfigScope>("user");
  const [configFile, setConfigFile] = useState<LocalConfigFile | null>(null);
  const [editorValue, setEditorValue] = useState("");
  const [configStatus, setConfigStatus] = useState<"idle" | "loading" | "saving">("idle");
  const [configError, setConfigError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveWarnings, setSaveWarnings] = useState<string[]>([]);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (status !== "ready") {
      return;
    }

    if (screenshotScenario?.name === "authed-remote") {
      startTransition(() => {
        setConfigFile(null);
        setEditorValue("");
        setConfigStatus("idle");
        setSaveMessage(null);
        setConfigError(
          "Local AlphaGSM config access is not available in the hosted Sector Alpha session.",
        );
      });
      return;
    }

    if (screenshotScenario?.name === "local") {
      const nextConfig = screenshotScenario.configFiles[selectedScope];
      startTransition(() => {
        setConfigFile(nextConfig);
        setEditorValue(nextConfig.contents);
        setConfigStatus("idle");
        setSaveMessage(null);
        setConfigError(nextConfig.readError);
      });
      return;
    }

    if (!environment?.supported) {
      setConfigFile(null);
      setEditorValue("");
      setConfigError("Local AlphaGSM config access is only available in the desktop app.");
      return;
    }

    let active = true;

    startTransition(() => {
      setConfigStatus("loading");
      setConfigError(null);
      setSaveMessage(null);
      setSaveWarnings([]);
    });

    void (async () => {
      try {
        const nextConfig = await readLocalConfig(selectedScope);
        if (!active) {
          return;
        }

        startTransition(() => {
          setConfigFile(nextConfig);
          setEditorValue(nextConfig.contents);
          setConfigStatus("idle");
          setConfigError(nextConfig.readError);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        const message =
          errorMessage(loadError, "Failed to read the local AlphaGSM config.");
        startTransition(() => {
          setConfigFile(null);
          setEditorValue("");
          setConfigStatus("idle");
          setConfigError(message);
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [environment?.supported, reloadToken, screenshotScenario, selectedScope, status]);

  async function handleSave() {
    if (screenshotScenario?.name === "local") {
      startTransition(() => {
        const nextConfig = {
          ...screenshotScenario.configFiles[selectedScope],
          contents: editorValue,
          exists: true,
          readError: null,
        };
        setConfigFile(nextConfig);
        setEditorValue(nextConfig.contents);
        setConfigStatus("idle");
        setConfigError(null);
        setSaveMessage(`${getScopeLabel(selectedScope)} saved in screenshot mode.`);
      });
      return;
    }

    startTransition(() => {
      setConfigStatus("saving");
      setConfigError(null);
      setSaveMessage(null);
      setSaveWarnings([]);
    });

    try {
      const { file: nextConfig, warnings } = await writeLocalConfig(
        selectedScope,
        editorValue,
        configFile?.modifiedMs ?? null,
      );
      startTransition(() => {
        setConfigFile(nextConfig);
        setEditorValue(nextConfig.contents);
        setConfigStatus("idle");
        setConfigError(nextConfig.readError);
        setSaveMessage(`${getScopeLabel(selectedScope)} saved.`);
        setSaveWarnings(warnings ?? []);
      });
    } catch (saveError) {
      const message =
        errorMessage(saveError, "Failed to write the local AlphaGSM config.");
      startTransition(() => {
        setConfigStatus("idle");
        setConfigError(message);
      });
    }
  }

  // A failed or partial load leaves the editor empty; saving then would replace the
  // real file with "" (or stale text). Only allow saving once a load has succeeded.
  const loadFailed = configFile === null || Boolean(configFile.readError);
  const saveDisabled =
    configStatus !== "idle" ||
    loadFailed ||
    !environment?.supported ||
    screenshotScenario?.name === "authed-remote";
  const configHeroArt = theme === "light" ? configSignalSchematicLight : configSignalSchematic;

  return (
    <section className="panel page-stack">
      <div className="page-header">
        <div>
          <p className="eyebrow">Runtime & Config</p>
          <h2>Runtime Configuration</h2>
          <p className="panel-copy">
            {screenshotScenario?.name === "authed-remote"
              ? "Hosted sessions keep local config disabled while the remote control plane is still mocked."
              : "Read and update the detected local AlphaGSM configuration without leaving the operations shell."}
          </p>
        </div>
      </div>

      <section className="module-hero" aria-label="Runtime configuration banner">
        <img
          alt="Signal schematic illustration for runtime configuration."
          className="module-hero-image"
          src={configHeroArt}
          style={{ objectPosition: "center center" }}
        />
        <div className="module-hero-overlay">
          <div className="module-brand-row">
            <span className="module-brand-mark module-brand-mark-cyan">CFG</span>
            <span className="module-brand-caption">Runtime Signals</span>
          </div>
          <p className="eyebrow">Configuration Surface</p>
          <h3>{screenshotScenario?.name === "authed-remote" ? "Hosted Config Preview" : "Local Runtime Controls"}</h3>
          <p className="panel-copy">
            {screenshotScenario?.name === "authed-remote"
              ? "Hosted sessions can preview the config surface while local bridge access remains disabled."
              : "Inspect runtime posture and update detected AlphaGSM config files without leaving the operations shell."}
          </p>
        </div>
        <p className="module-hero-credit">First-party operations artwork stored in this repository.</p>
      </section>

      <div className="detail-grid">
        <article className="detail-card">
          <p className="eyebrow">Runtime State</p>
          <dl className="detail-list">
            <div>
              <dt>Discovery status</dt>
              <dd>{status}</dd>
            </div>
            <div>
              <dt>Runtime backend</dt>
              <dd>{environment?.runtimeBackend ?? "unknown"}</dd>
            </div>
            <div>
              <dt>Config accessible</dt>
              <dd>{environment?.configAccessible ? "Yes" : "No"}</dd>
            </div>
          </dl>
        </article>

        <article className="detail-card">
          <p className="eyebrow">Scope</p>
          <div className="scope-toggle" role="tablist" aria-label="Config scope">
            {CONFIG_SCOPES.map((scope) => (
              <button
                aria-selected={selectedScope === scope}
                className={selectedScope === scope ? "scope-button scope-button-active" : "scope-button"}
                key={scope}
                onClick={() => setSelectedScope(scope)}
                role="tab"
                type="button"
              >
                {getScopeLabel(scope)}
              </button>
            ))}
          </div>
          <p className="panel-copy">Switch between the user and system AlphaGSM config files.</p>
        </article>
      </div>

      {environmentError ? (
        <div className="status-banner status-banner-error" role="alert">
          {environmentError}
        </div>
      ) : null}

      {configError ? (
        <div className="status-banner status-banner-error" role="alert">
          {configError}
        </div>
      ) : null}

      {saveMessage ? <div className="status-banner status-banner-success">{saveMessage}</div> : null}

      {saveWarnings.length > 0 ? (
        <div className="status-banner status-banner-warning" role="status">
          <p>Saved, but AlphaGSM may not accept these settings:</p>
          <ul>
            {saveWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <article className="detail-card page-stack">
        <div className="config-meta">
          <div>
            <p className="eyebrow">Current file</p>
            <p className="panel-copy">{configFile?.path || "No config path available"}</p>
          </div>
          <div>
            <p className="eyebrow">Exists</p>
            <p className="panel-copy">{configFile?.exists ? "Yes" : "No"}</p>
          </div>
          <div>
            <p className="eyebrow">Mode</p>
            <p className="panel-copy">{configStatus}</p>
          </div>
        </div>

        <label className="config-editor-label" htmlFor="config-editor">
          AlphaGSM config contents
        </label>
        <textarea
          className="config-editor"
          disabled={screenshotScenario?.name === "authed-remote"}
          id="config-editor"
          onChange={(event) => setEditorValue(event.target.value)}
          value={editorValue}
        />

        <div className="config-actions">
          <button className="action-button" disabled={saveDisabled} onClick={() => void handleSave()} type="button">
            {configStatus === "saving" ? "Saving..." : "Save config"}
          </button>
          {screenshotScenario ? null : (
            <button
              className="action-button action-button-secondary"
              disabled={configStatus !== "idle" || !environment?.supported}
              onClick={() => {
                // Reloading replaces the editor, so ask before throwing away unsaved edits.
                const unsaved = configFile !== null && editorValue !== configFile.contents;
                if (unsaved && !window.confirm("Discard your unsaved changes and reload the config from disk?")) return;
                setReloadToken((token) => token + 1);
              }}
              type="button"
            >
              Reload from disk
            </button>
          )}
        </div>
      </article>
    </section>
  );
}