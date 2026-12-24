import { startTransition, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { ServerSummary } from "../../domain/models";
import { RemoteSessionStatusGrid } from "../../components/RemoteSessionStatusGrid";
import { ServerFleetScopeSwitcher } from "../../components/ServerFleetScopeSwitcher";
import { useScreenshotScenario } from "../demo/scenarios";
import { useLocalEnvironment } from "../local/useLocalEnvironment";
import { getRemoteApiBaseUrl, getRemoteApiClient } from "../../platform/remoteApi";
import {
  getAlphaPlatformBaseUrl,
  loginToAlphaPlatform,
  logoutRemoteAuthSession,
} from "../../platform/remoteAuth";
import { useServerFleetScope } from "../../platform/serverFleetScope";
import { useRemoteAccessState } from "../../platform/useRemoteAccessState";
import { isTauriRuntime } from "../../platform/runtime";
import overviewCommandMesh from "../../assets/page-art/overview-command-mesh.svg";
import { errorMessage } from "../../platform/errors";

function formatRuntimeLabel(runtimeBackend: string) {
  switch (runtimeBackend) {
    case "docker":
      return "Docker";
    case "subprocess":
      return "Subprocess";
    default:
      return "Unknown";
  }
}

export function OverviewPage() {
  const liveEnvironment = useLocalEnvironment();
  const screenshotScenario = useScreenshotScenario();
  const alphaPlatformBaseUrl = getAlphaPlatformBaseUrl();
  const controllerBaseUrl = getRemoteApiBaseUrl();
  const {
    controllerConfigured,
    remoteAuthAvailable: configuredRemoteAuth,
    session: hydratedRemoteSession,
    sessionReady,
    enabled: remoteAccessEnabled,
  } = useRemoteAccessState();
  const { scope: fleetScope, setScope: setFleetScope } = useServerFleetScope();
  const { status, environment, error, refresh } =
    screenshotScenario?.localEnvironmentState ?? liveEnvironment;
  const localOperationsAvailable = Boolean(screenshotScenario?.localEnvironmentState.environment?.supported)
    || (isTauriRuntime() && environment?.supported !== false);
  const scenarioSearch = screenshotScenario
    ? `?scenario=${encodeURIComponent(screenshotScenario.name)}`
    : "";
  const scenarioRemoteServers = screenshotScenario?.remoteServers;
  const remoteAuthAvailable = !screenshotScenario && configuredRemoteAuth;
  const remoteSession = screenshotScenario ? null : hydratedRemoteSession;
  const liveRemoteEnabled = scenarioRemoteServers === undefined && remoteAccessEnabled;
  const remoteFleetConnected = liveRemoteEnabled || screenshotScenario?.name === "authed-remote";
  const [remoteServers, setRemoteServers] = useState<ServerSummary[]>(scenarioRemoteServers ?? []);
  const [remoteStatus, setRemoteStatus] = useState<"idle" | "loading" | "ready" | "error">(
    scenarioRemoteServers !== undefined ? "ready" : "idle",
  );
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authStatus, setAuthStatus] = useState<"idle" | "working">("idle");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const remoteFleetValue = !remoteFleetConnected
    ? "Not connected"
    : remoteStatus === "error"
      ? "Unavailable"
      : remoteStatus === "ready" ? remoteServers.length : "Connecting…";

  useEffect(() => {
    if (scenarioRemoteServers !== undefined) {
      startTransition(() => {
        setRemoteServers(scenarioRemoteServers);
        setRemoteStatus("ready");
        setRemoteError(null);
      });
      return;
    }

    if (!liveRemoteEnabled) {
      startTransition(() => {
        setRemoteServers([]);
        setRemoteStatus("idle");
        setRemoteError(null);
      });
      return;
    }

    startTransition(() => {
      setRemoteStatus("loading");
      setRemoteError(null);
    });

    getRemoteApiClient()
      .listServers()
      .then((result) => {
        startTransition(() => {
          setRemoteServers(result);
          setRemoteStatus("ready");
        });
      })
      .catch((remoteFailure: unknown) => {
        startTransition(() => {
          setRemoteStatus("error");
          setRemoteError(
            errorMessage(remoteFailure, "Remote fleet discovery failed."),
          );
        });
      });
  }, [liveRemoteEnabled, scenarioRemoteServers]);

  async function handleRemoteSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!authUsername.trim() || !authPassword) {
      startTransition(() => {
        setAuthError("Username and password are required for Alpha Platform sign-in.");
        setAuthMessage(null);
      });
      return;
    }

    startTransition(() => {
      setAuthStatus("working");
      setAuthError(null);
      setAuthMessage(null);
    });

    try {
      await loginToAlphaPlatform({
        username: authUsername.trim(),
        password: authPassword,
      });

      startTransition(() => {
        setAuthStatus("idle");
        setAuthPassword("");
        setAuthMessage("Signed in through Alpha Platform. Remote controller access is ready.");
      });
    } catch (authFailure) {
      startTransition(() => {
        setAuthStatus("idle");
        setAuthError(
          errorMessage(authFailure, "Sector Alpha sign-in failed."),
        );
      });
    }
  }

  async function handleRemoteSignOut() {
    startTransition(() => {
      setAuthStatus("working");
      setAuthError(null);
      setAuthMessage(null);
    });

    try {
      await logoutRemoteAuthSession();
    } catch (failure) {
      startTransition(() => {
        setAuthStatus("idle");
        setAuthError(errorMessage(failure, "Sector Alpha sign-out failed."));
      });
      return;
    }

    startTransition(() => {
      setAuthStatus("idle");
      setAuthPassword("");
      setRemoteServers([]);
      setRemoteStatus("idle");
      setRemoteError(null);
      setAuthMessage("Signed out from Alpha Platform for remote controller access.");
    });
  }

  return (
    <section className="panel page-stack overview-page">
      <div className="page-header">
        <div>
          <p className="eyebrow">Overview</p>
          <h2>Operations Overview</h2>
          <p className="panel-copy">
            {screenshotScenario?.name === "authed-remote" || !localOperationsAvailable
              ? "Monitor your remote game servers and connected machines."
              : liveRemoteEnabled && localOperationsAvailable
                ? "Monitor your game servers across this machine and your remote fleet."
                : "Open your fleet, check your environment, or connect another machine."}
          </p>
        </div>

        <button className="action-button action-button-secondary" disabled={!localOperationsAvailable || status === "loading"} onClick={() => void refresh(true)} type="button">
          Refresh discovery
        </button>
      </div>

      <div className="button-row overview-primary-actions">
        <Link className="action-button" to={`/servers${scenarioSearch}`}>View servers</Link>
        <Link className="action-button action-button-secondary" to={`/nodes${scenarioSearch}#ssh-machines`}>Connect machine</Link>
      </div>

      {!localOperationsAvailable ? (
        <p className="panel-copy overview-capability-note">Local operations require the desktop app. Use remote access to manage your controller fleet in this browser.</p>
      ) : null}

      {status === "loading" ? (
        <div className="status-banner">Discovering local AlphaGSM environment...</div>
      ) : null}

      {status === "error" ? (
        <div className="status-banner status-banner-error" role="alert">
          {error}
        </div>
      ) : null}

      {localOperationsAvailable && environment?.issues.length ? (
        <div className="status-banner status-banner-warning" role="status">
          <ul>
            {environment.issues.map((issue) => <li key={issue}>{issue}</li>)}
          </ul>
        </div>
      ) : null}

      {authMessage ? (
        <div className="status-banner status-banner-success">
          {authMessage}
        </div>
      ) : null}

      {authError ? (
        <div className="status-banner status-banner-error" role="alert">
          {authError}
        </div>
      ) : null}

      {liveRemoteEnabled && remoteStatus === "loading" ? (
        <div className="status-banner" role="status">
          Loading remote fleet from alphagsm-controller...
        </div>
      ) : null}

      {liveRemoteEnabled && remoteStatus === "error" ? (
        <div className="status-banner status-banner-error" role="alert">
          {remoteError ?? "Remote fleet discovery failed."}
        </div>
      ) : null}

      {localOperationsAvailable && environment && !environment.alphagsmInstalled ? (
        <article className="detail-card page-stack">
          <h3>Prepare this computer</h3>
          <p className="panel-copy">Set up the tools you need to download and run a game server.</p>
          <div className="button-row">
            <Link className="action-button" to={`/setup${scenarioSearch}`}>Set up this computer</Link>
          </div>
        </article>
      ) : null}

      {environment ? (
        <div className="stat-grid overview-summary">
          <article className="stat-card">
            <p className="stat-label">Servers on this machine</p>
            <strong>{localOperationsAvailable ? environment.servers.length : "Unavailable"}</strong>
            <span>{localOperationsAvailable ? `${formatRuntimeLabel(environment.runtimeBackend)} runtime` : "Desktop app required"}</span>
          </article>
          <article className="stat-card">
            <p className="stat-label">Remote fleet</p>
            <strong>{remoteFleetValue}</strong>
            <span>{remoteFleetConnected ? "Controller servers" : "Sign in or configure controller access"}</span>
          </article>
        </div>
      ) : null}

      <section className="module-hero" aria-label="Operations overview banner">
        <img
          alt="Command mesh illustration for the operations overview."
          className="module-hero-image"
          src={overviewCommandMesh}
          style={{ objectPosition: "center center" }}
        />
        <div className="module-hero-overlay">
          <div className="module-brand-row">
            <span className="module-brand-mark module-brand-mark-cyan">OPS</span>
            <span className="module-brand-caption">Command Mesh</span>
          </div>
          <p className="eyebrow">Operations Posture</p>
          <h3>
            {screenshotScenario?.name === "authed-remote"
              ? "Remote Control Plane"
              : liveRemoteEnabled && localOperationsAvailable
                ? "Desktop + Remote View"
                : localOperationsAvailable ? "Desktop Command View" : "Remote Command View"}
          </h3>
          <p className="panel-copy">
            {screenshotScenario?.name === "authed-remote"
              ? "Check server health and capacity across your connected controller fleet."
              : liveRemoteEnabled && localOperationsAvailable
                ? "Operate local servers and keep your remote fleet within reach."
                : localOperationsAvailable ? "Your game servers and machine connections, together in one console." : "Manage controller servers in your browser. Open the desktop app for local operations."}
          </p>
        </div>
        <p className="module-hero-credit">AlphaGSM operations artwork.</p>
      </section>

      {environment ? (
        <details className="overview-disclosure">
          <summary>Local environment details</summary>
          <div className="page-stack disclosure-body">
            <div className="stat-grid">
              <article className="stat-card">
                <p className="stat-label">Bridge support</p>
                <strong>{localOperationsAvailable ? "Desktop local mode" : "Unavailable"}</strong>
                <span>{localOperationsAvailable ? "Local operations available" : "Desktop app required"}</span>
              </article>

              <article className="stat-card">
                <p className="stat-label">Runtime backend</p>
                <strong>{formatRuntimeLabel(environment.runtimeBackend)}</strong>
                <span>
                  Docker {environment.dockerAvailable ? "detected" : "not detected"}
                </span>
              </article>

              <article className="stat-card">
                <p className="stat-label">AlphaGSM root</p>
                <strong>{environment.alphagsmRoot ?? "Not found"}</strong>
                <span>{environment.alphagsmInstalled ? "Install detected" : "Install missing"}</span>
              </article>

              <article className="stat-card">
                <p className="stat-label">Local servers</p>
                <strong>{environment.servers.length}</strong>
                <span>{environment.serverDataPath || "No server data path detected"}</span>
              </article>

              {screenshotScenario ? (
                <article className="stat-card">
                  <p className="stat-label">Session</p>
                  <strong>{screenshotScenario.actorLabel}</strong>
                  <span>{screenshotScenario.label}</span>
                </article>
              ) : null}

              {remoteServers.length > 0 || liveRemoteEnabled ? (
                <article className="stat-card">
                  <p className="stat-label">Remote servers</p>
                  <strong>{remoteFleetValue}</strong>
                  <span>
                    {screenshotScenario?.name === "authed-remote"
                      ? "Mocked authenticated fleet"
                      : liveRemoteEnabled
                        ? "Live controller inventory"
                        : "No remote fleet connected"}
                  </span>
                </article>
              ) : null}
            </div>

            <div className="detail-grid">
              <article className="detail-card">
                <p className="eyebrow">Environment</p>
                <dl className="detail-list">
                  <div>
                    <dt>AlphaGSM installed</dt>
                    <dd>{environment.alphagsmInstalled ? "Yes" : "No"}</dd>
                  </div>
                  <div>
                    <dt>Config accessible</dt>
                    <dd>{environment.configAccessible ? "Yes" : "No"}</dd>
                  </div>
                  <div>
                    <dt>System config</dt>
                    <dd>{environment.systemConfig.path || "Not found"}</dd>
                  </div>
                  <div>
                    <dt>User config</dt>
                    <dd>{environment.userConfig.path || "Not found"}</dd>
                  </div>
                </dl>
              </article>

              {!localOperationsAvailable || environment.issues.length === 0 ? (
                <article className="detail-card">
                  <p className="eyebrow">Discovery Issues</p>
                  {environment.issues.length > 0 ? (
                    <ul className="issue-list">
                      {environment.issues.map((issue) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="panel-copy">No local discovery issues reported.</p>
                  )}
                </article>
              ) : null}

              {remoteServers.length > 0 ? (
                <article className="detail-card">
                  <p className="eyebrow">
                    {screenshotScenario?.name === "authed-remote"
                      ? "Authenticated Remote Fleet"
                      : "Remote Fleet"}
                  </p>
                  <dl className="detail-list">
                    <div>
                      <dt>Primary node</dt>
                      <dd>{remoteServers[0]?.name ?? "No remote servers"}</dd>
                    </div>
                    <div>
                      <dt>Running now</dt>
                      <dd>
                        {
                          remoteServers.filter((server) => server.status === "running")
                            .length
                        }
                      </dd>
                    </div>
                    <div>
                      <dt>Provisioning</dt>
                      <dd>
                        {
                          remoteServers.filter(
                            (server) => server.status === "provisioning",
                          ).length
                        }
                      </dd>
                    </div>
                  </dl>
                </article>
              ) : null}
            </div>


          </div>
        </details>
      ) : null}
      {!screenshotScenario ? (
        <details className="overview-disclosure">
          <summary>Remote access &amp; fleet preference</summary>
          <div className="page-stack disclosure-body">
            <RemoteSessionStatusGrid
              alphaPlatformBaseUrl={alphaPlatformBaseUrl}
              controllerBaseUrl={controllerBaseUrl}
              remoteAuthAvailable={configuredRemoteAuth}
              session={hydratedRemoteSession}
              sessionReady={sessionReady}
            />

            <article className="detail-card page-stack">
              <div>
                <p className="eyebrow">Fleet Scope</p>
                <h3>{fleetScope === "remote" ? "Remote Controller First" : "Local Desktop First"}</h3>
                <p className="panel-copy">
                  Choose which fleet appears first when local servers and the remote controller are available.
                </p>
              </div>

              <ServerFleetScopeSwitcher
                onChange={setFleetScope}
                remoteSelectable={controllerConfigured}
                scope={fleetScope}
              />
            </article>

            {remoteAuthAvailable ? (
              <article className="detail-card page-stack">
                <div>
                  <p className="eyebrow">Remote Auth</p>
                  <h3>{remoteSession ? "Alpha Platform Session Active" : "Sign In For Remote Access"}</h3>
                  <p className="panel-copy">
                    Sign in to Alpha Platform to manage the controller servers available to your account.
                  </p>
                </div>

                {remoteSession ? (
                  <>
                    <p className="panel-copy">
                      Signed in as {remoteSession.accountName}.
                    </p>
                    <div className="button-row">
                      <button
                        className="action-button action-button-secondary"
                        disabled={authStatus === "working"}
                        onClick={() => void handleRemoteSignOut()}
                        type="button"
                      >
                        {authStatus === "working" ? "Signing out..." : "Sign out"}
                      </button>
                    </div>
                  </>
                ) : (
                  <form className="page-stack" onSubmit={(event) => void handleRemoteSignIn(event)}>
                    <div className="inline-form-row">
                      <label className="form-field">
                        <span className="stat-label">Username</span>
                        <input
                          autoComplete="username"
                          className="command-input"
                          disabled={authStatus === "working"}
                          onChange={(event) => setAuthUsername(event.target.value)}
                          type="text"
                          value={authUsername}
                        />
                      </label>

                      <label className="form-field">
                        <span className="stat-label">Password</span>
                        <input
                          autoComplete="current-password"
                          className="command-input"
                          disabled={authStatus === "working"}
                          onChange={(event) => setAuthPassword(event.target.value)}
                          type="password"
                          value={authPassword}
                        />
                      </label>
                    </div>

                    <div className="button-row">
                      <button className="action-button" disabled={authStatus === "working"} type="submit">
                        {authStatus === "working" ? "Signing in..." : "Sign in to Alpha Platform"}
                      </button>
                    </div>
                  </form>
                )}
              </article>
            ) : null}
          </div>
        </details>
      ) : null}
    </section>
  );
}
