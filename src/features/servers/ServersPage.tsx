import { useServerTelemetry } from "./useServerTelemetry";
import { MinecraftNotice } from "./MinecraftNotice";
import { Download, Link2, Server } from "lucide-react";
import { startTransition, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { RemoteAccessCallout } from "../../components/RemoteAccessCallout";
import { isTauriRuntime } from "../../platform/runtime";
import { LibraryServerCard, type LibraryInstance } from "./LibraryServerCard";
import { readSetupDraft } from "../setup/setupDraft";
import { gameCatalogHref } from "./gameCatalog";
import { useServerDisplayNames } from "./serverNames";
import { LibraryGameShelf } from "./LibraryGameShelf";
import type { ServerSummary } from "../../domain/models";
import { getRemoteApiClient } from "../../platform/remoteApi";
import { useServerFleetScope } from "../../platform/serverFleetScope";
import { useRemoteAccessState } from "../../platform/useRemoteAccessState";
import { useScreenshotScenario, type ScreenshotScenario } from "../demo/scenarios";
import { useLocalEnvironment, type LocalEnvironmentState } from "../local/useLocalEnvironment";
import { canDownloadLocally } from "../local/downloadReadiness";
import { useSshFleet } from "../nodes/useSshFleet";
import { serverHref, serverIdentity, type ServerSource } from "./serverTargets";
import {
  loadServerBannerOverrides,
  subscribeServerBannerOverrides,
  type ServerBannerOverrides,
} from "./serverVisuals";
import { errorMessage } from "../../platform/errors";

const heroPhoto = { sourceUrl: "https://unsplash.com/photos/aerial-shot-of-forest-2Hzmz15wGik", photographerName: "pine watt" };

type RemoteLoadState = "idle" | "loading" | "ready" | "error";

function emptyLibraryCopy(options: {
  browserNeedsConnection: boolean;
  controllerNeedsSignIn: boolean;
  hasConnectionError: boolean;
  needsLocalSetup: boolean;
  desktop: boolean;
}): [string, string] {
  if (options.browserNeedsConnection) {
    return ["Connect your fleet", "Connect to the service that manages your servers, or explore a sample library."];
  }
  if (options.hasConnectionError) {
    return ["Some machines are unavailable", "Check the machine connections below and refresh the library."];
  }
  if (options.controllerNeedsSignIn && !options.desktop) {
    return ["Sign in to see your servers", "Your server manager is connected. Sign in with an account that has access to your fleet."];
  }
  if (options.needsLocalSetup) {
    return ["Host your first server here", "Set up AlphaGSM on this computer to download and run a game server."];
  }
  return ["Your library is empty", options.desktop
    ? "Download your first game server or connect a machine with existing servers."
    : "This account has no servers on the connected manager."];
}

export function ServersPage() {
  const screenshotScenario = useScreenshotScenario();
  if (screenshotScenario) {
    return <ServersPageContents screenshotScenario={screenshotScenario} liveEnvironment={screenshotScenario.localEnvironmentState}
      remoteAccess={{ controllerConfigured: false, remoteAuthAvailable: false, sessionReady: true, enabled: false }} />;
  }
  return <LiveServersPage />;
}

function LiveServersPage() {
  const liveEnvironment = useLocalEnvironment();
  const remoteAccess = useRemoteAccessState();
  return <ServersPageContents screenshotScenario={null} liveEnvironment={liveEnvironment} remoteAccess={remoteAccess} />;
}

function ServersPageContents({ liveEnvironment, screenshotScenario, remoteAccess }: {
  liveEnvironment: LocalEnvironmentState;
  screenshotScenario: ScreenshotScenario | null;
  remoteAccess: Pick<ReturnType<typeof useRemoteAccessState>, "controllerConfigured" | "remoteAuthAvailable" | "sessionReady" | "enabled">;
}) {
  const sshFleet = useSshFleet();
  const displayNames = useServerDisplayNames();
  const continued = !screenshotScenario && isTauriRuntime() ? readSetupDraft() : null;
  const continueHref = continued?.step === "prepare"
    ? `/setup?${new URLSearchParams({ game: continued.moduleId })}`
    : continued ? gameCatalogHref("/servers/create", continued.destination, undefined, continued.moduleId) : null;
  const {
    controllerConfigured,
    remoteAuthAvailable,
    sessionReady,
    enabled: remoteAccessEnabled,
  } = remoteAccess;
  const { status, environment, error, refresh } =
    screenshotScenario?.localEnvironmentState ?? liveEnvironment;
  const scenarioSearch = screenshotScenario
    ? `?scenario=${encodeURIComponent(screenshotScenario.name)}`
    : "";
  const scenarioRemoteServers = screenshotScenario?.remoteServers;
  const isRemoteScenario = screenshotScenario?.name === "authed-remote";
  const liveRemoteEnabled = scenarioRemoteServers === undefined && remoteAccessEnabled;
  const showRemoteAccessCallout =
    !screenshotScenario && controllerConfigured && sessionReady && !remoteAccessEnabled;
  const { scope: preferredFleetScope } = useServerFleetScope();
  const [remoteServers, setRemoteServers] = useState<ServerSummary[]>(scenarioRemoteServers ?? []);
  const [remoteLoadState, setRemoteLoadState] = useState<RemoteLoadState>(
    scenarioRemoteServers !== undefined ? "ready" : "idle",
  );
  const [remoteLoadError, setRemoteLoadError] = useState<string | null>(null);
  const [remoteRefresh, setRemoteRefresh] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [bannerOverrides, setBannerOverrides] = useState<ServerBannerOverrides>({});
  const [bannerFeedback, setBannerFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [machineFilter, setMachineFilter] = useState("all");
  const [view, setView] = useState<"grid" | "list">("grid");
  const desktop = isTauriRuntime() || Boolean(screenshotScenario);
  const controllerServers = liveRemoteEnabled || scenarioRemoteServers?.length ? remoteServers : [];
  const machines = [
    ...(environment?.supported && !isRemoteScenario ? [{ key: "local", name: "This machine" }] : []),
    ...(controllerServers.length || liveRemoteEnabled ? [{ key: "controller", name: "Remote controller" }] : []),
    ...sshFleet.nodes.map((node) => ({ key: `ssh:${node.id}`, name: node.name })),
  ];
  const machine = machines.some((entry) => entry.key === machineFilter) ? machineFilter : "all";
  const selectedNode = sshFleet.nodes.find((node) => `ssh:${node.id}` === machine);
  const catalogParams = new URLSearchParams(scenarioSearch);
  if (selectedNode) {
    catalogParams.set("target", "ssh");
    catalogParams.set("nodeId", selectedNode.id);
  }
  const catalogHref = `/games${catalogParams.size ? `?${catalogParams}` : ""}`;

  function instance(id: string, name: string, source: ServerSource, machineName: string,
    statusLabel: string, searchTerms: (string | undefined)[], moduleId: string | null = null): LibraryInstance {
    name = displayNames[serverIdentity(source, id)] ?? name;
    const game = moduleId ? screenshotScenario?.gameModules.find((module) => module.id === moduleId)?.displayName ?? moduleId : null;
    return {
      id, name, source, machine: machineName, status: statusLabel, moduleId, game,
      search: [id, name, machineName, moduleId, game, ...searchTerms].filter(Boolean).join(" ").toLocaleLowerCase(),
      machineKey: source.transport === "ssh" ? `ssh:${source.nodeId}` : source.transport,
      href: serverHref(source, id, screenshotScenario?.name),
    };
  }

  const localInstances = (isRemoteScenario ? [] : environment?.servers ?? []).map((server): LibraryInstance => ({
    ...instance(server.id, server.id, { transport: "local" }, "This machine", "Status unknown",
      ["local", server.path], server.module ?? screenshotScenario?.serverDetails[server.id]?.module ?? null),
    definitionUnreadable: server.corrupt,
  }));
  const localIssues = desktop && environment?.supported && !isRemoteScenario ? environment.issues : [];
  const controllerInstances = controllerServers.map((server) => ({
    ...instance(server.id, server.name, { transport: "controller" }, "Remote controller",
      remoteLoadState === "error" ? "Unavailable" : server.status === "running" ? "Online" : server.status === "stopped" ? "Offline" : "Unavailable",
      [server.location, server.map], isRemoteScenario ? screenshotScenario?.serverDetails[server.id]?.module : null),
    playerCount: server.playerCount, map: server.map,
  }));
  const sshInstances = sshFleet.nodes.flatMap((node) =>
    (sshFleet.inventoryByNode[node.id]?.servers ?? []).map(({ serverId, moduleId }) =>
      instance(serverId, serverId, { transport: "ssh", nodeId: node.id }, node.name, "Status unknown", ["ssh", node.host], moduleId ?? null)));
  const instances = preferredFleetScope === "remote"
    ? [...controllerInstances, ...localInstances, ...sshInstances]
    : [...localInstances, ...controllerInstances, ...sshInstances];
  const query = searchQuery.trim().toLocaleLowerCase();
  const visibleInventory = instances.filter((entry) => (machine === "all" || entry.machineKey === machine) && entry.search.includes(query));
  const telemetry = useServerTelemetry(visibleInventory.flatMap((entry) => entry.source.transport === "controller"
    ? [] : [{ id: entry.id, source: entry.source }]), !screenshotScenario);
  const visible = visibleInventory.map((entry): LibraryInstance => {
    if (entry.source.transport === "controller" || screenshotScenario) return entry;
    const current = telemetry.byId[serverIdentity(entry.source, entry.id)];
    return { ...entry, status: !current || current.state === "checking" ? "Checking status…"
      : current.state === "online" ? "Online" : current.state === "offline" ? "Offline" : "Unavailable",
      runtimeRunning: current?.runtimeRunning, playerCount: current?.playerCount, maxPlayers: current?.maxPlayers, map: current?.map,
      statusError: current?.error, checkedAt: current?.checkedAt };
  });
  const groups = [
    { label: "Online", entries: visible.filter((entry) => entry.status === "Online") },
    { label: "Offline", entries: visible.filter((entry) => entry.status === "Offline") },
    { label: "Unavailable or checking", entries: visible.filter((entry) => entry.status !== "Online" && entry.status !== "Offline") },
  ];
  const loading = status === "loading" || remoteLoadState === "loading" || sshFleet.loading
    || (controllerConfigured && !sessionReady) || (liveRemoteEnabled && remoteLoadState === "idle")
    || Object.values(sshFleet.inventoryByNode).some((entry) => entry.loading);
  const failedNodes = sshFleet.nodes.filter((node) => sshFleet.inventoryByNode[node.id]?.error);
  const unavailable = Boolean(error || sshFleet.error || failedNodes.length || remoteLoadState === "error");
  const needsSetup = desktop && environment?.supported && !canDownloadLocally(environment) && !isRemoteScenario;
  const setupHref = `/setup${scenarioSearch}`;
  const unconfiguredBrowser = !desktop && !controllerConfigured && !screenshotScenario;

  const [emptyTitle, emptyDescription] = emptyLibraryCopy({
    browserNeedsConnection: unconfiguredBrowser,
    controllerNeedsSignIn: showRemoteAccessCallout,
    hasConnectionError: unavailable,
    needsLocalSetup: Boolean(needsSetup),
    desktop,
  });

  useEffect(() => {
    const reloadBannerOverrides = () => {
      const overrides = loadServerBannerOverrides();
      startTransition(() => setBannerOverrides(overrides));
    };
    const unsubscribe = subscribeServerBannerOverrides(reloadBannerOverrides);
    reloadBannerOverrides();
    return unsubscribe;
  }, []);

  useEffect(() => {
    let active = true;
    if (scenarioRemoteServers !== undefined) {
      startTransition(() => {
        setRemoteServers(scenarioRemoteServers);
        setRemoteLoadState("ready");
        setRemoteLoadError(null);
      });
      return;
    }

    if (!liveRemoteEnabled) {
      startTransition(() => {
        setRemoteServers([]);
        setRemoteLoadState("idle");
        setRemoteLoadError(null);
      });
      return;
    }

    startTransition(() => {
      setRemoteLoadState("loading");
      setRemoteLoadError(null);
    });

    getRemoteApiClient()
      .listServers()
      .then((result) => {
        if (!active) return;
        startTransition(() => {
          setRemoteServers(result);
          setRemoteLoadState("ready");
        });
      })
      .catch((remoteFailure: unknown) => {
        if (!active) return;
        startTransition(() => {
          setRemoteLoadState("error");
          setRemoteLoadError(
            errorMessage(remoteFailure, "Failed to load remote servers."),
          );
        });
      });
    return () => { active = false; };
  }, [liveRemoteEnabled, scenarioRemoteServers, remoteRefresh]);

  useEffect(() => {
    if (!liveRemoteEnabled) return;
    const refreshVisible = () => { if (!document.hidden) setRemoteRefresh((value) => value + 1); };
    const timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refreshVisible); };
  }, [liveRemoteEnabled]);

  function refreshFleet() {
    void Promise.allSettled([refresh(true), sshFleet.refresh(), telemetry.refresh()]);
    if (liveRemoteEnabled) setRemoteRefresh((current) => current + 1);
  }

  function showNotice(message: string, error = false) {
    setBannerFeedback({ tone: error ? "error" : "success", message });
  }

  return (
    <section className={`server-library${continued || instances.length > 0 ? " server-library-populated" : ""}`}>
      <header className="library-hero">
        <div className="library-hero-copy">
          <h1>Server Library</h1>
          <p>Your game servers, across all your machines.</p>
          <div className="library-hero-actions button-row">
            <Link className="action-button" to={catalogHref}><Download aria-hidden="true" size={16} />Download a game server</Link>
            <Link className="action-button action-button-secondary" to={desktop ? `/nodes${scenarioSearch}#ssh-machines` : "/session"}>
              <Link2 aria-hidden="true" size={16} />{desktop ? "Connect machine" : "Connect to a server manager"}
            </Link>
          </div>
        </div>
        <a className="library-hero-credit" href={heroPhoto.sourceUrl} rel="noreferrer" target="_blank">Photo by {heroPhoto.photographerName}</a>
      </header>

      {continued && continueHref && <div className="library-empty library-continue">
        <h2>Pick up where you left off</h2>
        <p>{continued.desiredName || "Your next game server"}</p>
        <Link className="library-preview-link" to={continueHref}>Continue setup</Link>
      </div>}
      <section className="library-results" aria-labelledby="library-results-heading">
        <div className="library-results-heading">
          <h2 id="library-results-heading">Your servers</h2>
          <button type="button" className="action-button action-button-secondary" onClick={refreshFleet} aria-label="Refresh library">Refresh</button>
        </div>
        {localIssues.length > 0 && <div className="status-banner status-banner-warning" role="status">
          <ul>{localIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
        </div>}
        {instances.length > 0 && <>
          <div className="library-toolbar">
            <label className="library-search"><span>Search servers</span>
              <input className="command-input" type="search" placeholder="Name, game or machine" value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)} />
            </label>
            <label className="library-machine"><span>Machine</span>
              <select className="fleet-card-select-input" value={machine} onChange={(event) => setMachineFilter(event.target.value)}>
                <option value="all">All machines</option>
                {machines.map((entry) => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
              </select>
            </label>
            <div className="library-view-toggle" role="group" aria-label="Library layout">
              {(["grid", "list"] as const).map((mode) => <button type="button" key={mode} aria-pressed={view === mode}
                onClick={() => setView(mode)}>{mode === "grid" ? "Grid" : "List"}</button>)}
            </div>
          </div>
          <p className="library-count" role="status">{visible.length} of {instances.length} servers</p>
        </>}

        {visible.length > 0 ? (
          <div className="library-status-groups">
            {groups.filter((group) => group.entries.length > 0).map((group) => <section key={group.label}
              className="library-status-group" aria-label={`${group.label} servers`}>
              <h3 className="library-group-heading">{group.label} <span>{group.entries.length}</span></h3>
              <div className={`library-grid${view === "list" ? " library-grid-list" : ""}`}>
                {group.entries.map((entry) => <LibraryServerCard key={serverIdentity(entry.source, entry.id)} instance={entry}
                  overrides={bannerOverrides} onNotice={showNotice} />)}
              </div>
            </section>)}
          </div>
        ) : instances.length > 0 ? (
          <div className="library-empty">
            <h3>No servers match your search</h3>
            <button className="action-button action-button-secondary" type="button" onClick={() => {
              setSearchQuery(""); setMachineFilter("all");
            }}>Clear filters</button>
          </div>
        ) : loading ? <p className="status-banner" role="status">Loading server inventory…</p> : (
          <div className="library-empty">
            <Server className="library-empty-icon" aria-hidden="true" size={22} />
            <div className="library-empty-copy">
              <h3>{emptyTitle}</h3>
              <p>{emptyDescription}</p>
            </div>
            {needsSetup && <Link className="action-button" to={setupHref}>Set up this computer</Link>}
            {unconfiguredBrowser && <Link className="library-preview-link" to="/?scenario=ssh-fleet">Explore sample library</Link>}
          </div>
        )}
        {bannerFeedback && <p className={`status-banner status-banner-${bannerFeedback.tone}`} role={bannerFeedback.tone === "error" ? "alert" : "status"}>
          {bannerFeedback.message}
        </p>}
      </section>

      <MinecraftNotice ids={visible.map(entry => entry.moduleId)} />
      {unconfiguredBrowser && !instances.length && !loading && <LibraryGameShelf />}

      <div className="library-diagnostics">
        {error && <p className="status-banner status-banner-error" role="alert">{error}</p>}
        {remoteLoadState === "loading" && <p role="status">Loading controller servers…</p>}
        {remoteLoadState === "error" && <div role="alert" className="status-banner status-banner-error">
          <p>{remoteLoadError ?? "Controller inventory unavailable."}</p>
          <button className="action-button action-button-secondary" type="button"
            onClick={() => setRemoteRefresh((value) => value + 1)}>Retry controller</button>
        </div>}
        {showRemoteAccessCallout && <RemoteAccessCallout title="Sign In For Remote Fleet Access"
          message={remoteAuthAvailable ? "Sign in to load the servers shared with this account." : "Review your controller connection in Session & Auth."}
          to={`/session${scenarioSearch}`} />}
        {sshFleet.error && <div role="alert" className="status-banner status-banner-error">
          <p>{sshFleet.error}</p><button type="button" onClick={() => void sshFleet.refresh()}>Retry SSH discovery</button>
        </div>}
        {failedNodes.map((node) => <section key={node.id} className="status-banner status-banner-error">
          <h3>{node.name}</h3><p role="alert">{sshFleet.inventoryByNode[node.id].error}</p>
          {sshFleet.inventoryByNode[node.id].lastSeen && sshFleet.inventoryByNode[node.id].servers.length > 0
            ? <p className="panel-copy">Servers shown from this machine: Last seen {new Date(sshFleet.inventoryByNode[node.id].lastSeen!).toLocaleTimeString()}</p>
            : null}
          <div className="button-row">{sshFleet.inventoryByNode[node.id].kind === "client-missing" ? null
            : <button className="action-button action-button-secondary" type="button"
              disabled={sshFleet.inventoryByNode[node.id].loading} onClick={() => void sshFleet.retryNode(node.id)}>
              {sshFleet.inventoryByNode[node.id].kind === "still-running" ? "Check status" : "Retry"}</button>}
            <Link className="action-button action-button-secondary" to={`/nodes${scenarioSearch}#ssh-machines`}>Connection settings</Link>
          </div>
        </section>)}
        {instances.length > 0 && sshFleet.loading && <p role="status">Loading SSH machines…</p>}
        {needsSetup && instances.length > 0 && <p className="panel-copy">
          <Link to={setupHref}>Set up this computer</Link> to run game servers here.
        </p>}
      </div>
    </section>
  );
}
