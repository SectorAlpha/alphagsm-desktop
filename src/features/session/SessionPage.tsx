import { startTransition, useEffect, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";

import { ServerFleetScopeSwitcher } from "../../components/ServerFleetScopeSwitcher";
import { RemoteSessionStatusGrid } from "../../components/RemoteSessionStatusGrid";
import {
  getRemoteApiBaseUrl,
  hydrateControllerBaseUrl,
  rememberControllerBaseUrl,
} from "../../platform/remoteApi";
import {
  getAlphaPlatformBaseUrl,
  loginToAlphaPlatform,
  logoutRemoteAuthSession,
} from "../../platform/remoteAuth";
import { useServerFleetScope } from "../../platform/serverFleetScope";
import { useRemoteAccessState } from "../../platform/useRemoteAccessState";

export function SessionPage() {
  const alphaPlatformBaseUrl = getAlphaPlatformBaseUrl();
  const {
    controllerConfigured,
    remoteAuthAvailable,
    session: remoteSession,
    sessionReady,
  } = useRemoteAccessState();
  const { scope: fleetScope, setScope: setFleetScope } = useServerFleetScope();

  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authStatus, setAuthStatus] = useState<"idle" | "working">("idle");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authMessage, setAuthMessage] = useState<string | null>(null);
  const [controllerUrlInput, setControllerUrlInput] = useState(() => getRemoteApiBaseUrl());
  const [savedControllerUrl, setSavedControllerUrl] = useState(() => getRemoteApiBaseUrl());
  const [controllerUrlError, setControllerUrlError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    void hydrateControllerBaseUrl()
      .then((saved) => {
        if (!active) {
          return;
        }
        setControllerUrlInput(saved);
        setSavedControllerUrl(saved);
      })
      .catch(() => {
        // Browser preview has no desktop command. Keep the synchronous URL.
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleSignIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!authUsername.trim() || !authPassword) {
      startTransition(() => {
        setAuthError("Username and password are required for Sector Alpha sign-in.");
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
      const session = await loginToAlphaPlatform({
        username: authUsername.trim(),
        password: authPassword,
      });
      const accountName = session.accountName?.trim() || authUsername.trim();

      startTransition(() => {
        setAuthStatus("idle");
        setAuthPassword("");
        setAuthMessage(`Signed in to Sector Alpha as ${accountName}.`);
      });
    } catch (failure) {
      startTransition(() => {
        setAuthStatus("idle");
        setAuthError(failure instanceof Error ? failure.message : "Sector Alpha sign-in failed.");
      });
    }
  }

  async function handleSaveControllerUrl(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setControllerUrlError(null);

    try {
      const saved = await invoke<string>("write_controller_base_url", {
        baseUrl: controllerUrlInput,
      });
      rememberControllerBaseUrl(saved);
      setSavedControllerUrl(saved);
      setControllerUrlInput(saved);
    } catch (failure) {
      setControllerUrlError(
        failure instanceof Error ? failure.message : "Could not save the controller URL.",
      );
    }
  }

  async function handleSignOut() {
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
        setAuthMessage(null);
        setAuthError(failure instanceof Error ? failure.message : "Sector Alpha sign-out failed.");
      });
      return;
    }

    startTransition(() => {
      setAuthStatus("idle");
      setAuthPassword("");
      setAuthMessage("Signed out from Alpha Platform for remote controller access.");
    });
  }

  return (
    <section className="panel page-stack">
      <div>
        <p className="eyebrow">Session</p>
        <h2>Remote Session</h2>
        <p className="panel-copy">
          Manage the Alpha Platform account session that authorizes desktop remote requests through alphagsm-controller.
        </p>
      </div>

      {authMessage ? <div className="status-banner status-banner-success">{authMessage}</div> : null}
      {authError ? <div className="status-banner status-banner-error" role="alert">{authError}</div> : null}

      <RemoteSessionStatusGrid
        alphaPlatformBaseUrl={alphaPlatformBaseUrl}
        controllerBaseUrl={savedControllerUrl}
        remoteAuthAvailable={remoteAuthAvailable}
        session={remoteSession}
        sessionReady={sessionReady}
      />

      <article className="detail-card page-stack">
        <div>
          <p className="eyebrow">Active Scope</p>
          <h3>Server Selection Mode</h3>
          <p className="panel-copy">
            Choose whether the desktop app should lead with the local AlphaGSM bridge or the remote controller fleet when you open the server inventory.
          </p>
        </div>

        <ServerFleetScopeSwitcher
          onChange={setFleetScope}
          remoteSelectable={controllerConfigured}
          scope={fleetScope}
        />

        <form className="page-stack" onSubmit={(event) => void handleSaveControllerUrl(event)}>
          <label className="form-field">
            <span className="stat-label">Controller URL</span>
            <input
              className="command-input"
              onChange={(event) => setControllerUrlInput(event.target.value)}
              type="text"
              value={controllerUrlInput}
            />
          </label>

          <div className="button-row">
            <button className="action-button" type="submit">
              Save controller URL
            </button>
          </div>

          <p className="panel-copy">
            Hosted servers are listed from this alphagsm-controller base URL after you sign in.
          </p>

          {controllerUrlError ? (
            <div className="status-banner status-banner-error" role="alert">
              {controllerUrlError}
            </div>
          ) : null}
        </form>
      </article>

      <article className="detail-card page-stack">
        <div>
          <p className="eyebrow">Account Access</p>
          <h3>{remoteSession ? "Active Alpha Platform Session" : "Sign In To Continue"}</h3>
          <p className="panel-copy">
            This session is used only for the controller-facing remote transport. Local AlphaGSM bridge operations remain separate.
          </p>
        </div>

        {remoteSession ? (
          <div className="button-row">
            <button
              className="action-button action-button-secondary"
              disabled={authStatus === "working"}
              onClick={() => void handleSignOut()}
              type="button"
            >
              {authStatus === "working" ? "Signing out..." : "Sign out"}
            </button>
          </div>
        ) : (
          <form className="page-stack" onSubmit={(event) => void handleSignIn(event)}>
            <div className="inline-form-row">
              <label className="form-field">
                <span className="stat-label">Username</span>
                <input
                  autoComplete="username"
                  className="command-input"
                  disabled={!remoteAuthAvailable || authStatus === "working"}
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
                  disabled={!remoteAuthAvailable || authStatus === "working"}
                  onChange={(event) => setAuthPassword(event.target.value)}
                  type="password"
                  value={authPassword}
                />
              </label>
            </div>

            <div className="button-row">
              <button
                className="action-button"
                disabled={!remoteAuthAvailable || authStatus === "working"}
                type="submit"
              >
                {authStatus === "working" ? "Signing in..." : "Sign in to Sector Alpha"}
              </button>
            </div>
          </form>
        )}
      </article>
    </section>
  );
}
