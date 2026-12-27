import { startTransition, useEffect, useState } from "react";
import { useAppTheme } from "../../app/theme";
import { RemoteAccessCallout } from "../../components/RemoteAccessCallout";
import { StatCard } from "../../components/StatCard";
import { useScreenshotScenario } from "../demo/scenarios";
import type { RemoteNode } from "../../domain/models";
import { getRemoteApiClient } from "../../platform/remoteApi";
import { useRemoteAccessState } from "../../platform/useRemoteAccessState";
import { SshMachinesSection } from "./SshMachinesSection";
import nodesClusterMap from "../../assets/page-art/nodes-cluster-map.svg";
import nodesClusterMapLight from "../../assets/page-art/nodes-cluster-map-light.svg";
import { errorMessage } from "../../platform/errors";

function nodeStatusLabel(status: RemoteNode["status"]): string {
  switch (status) {
    case "online": return "Online";
    case "degraded": return "Degraded";
    case "offline": return "Offline";
    case "provisioning": return "Provisioning";
    default: return "Unknown";
  }
}

function nodeStatusTone(
  status: RemoteNode["status"],
): "default" | "success" | "warning" | "error" {
  switch (status) {
    case "online": return "success";
    case "degraded": return "warning";
    case "offline": return "error";
    case "provisioning": return "warning";
    default: return "default";
  }
}

function NodeCapacityBar({ serverCount, capacity }: { serverCount: number; capacity: number }) {
  const pct = capacity > 0 ? Math.min(100, Math.round((serverCount / capacity) * 100)) : 0;
  const overloaded = pct >= 100;
  const high = pct >= 75;
  const barColor = overloaded
    ? "var(--warn)"
    : high
      ? "oklch(0.75 0.18 55)"
      : "linear-gradient(90deg, var(--accent), var(--accent-strong))";
  return (
    <div
      aria-label={`Capacity: ${serverCount} of ${capacity} servers`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={`${serverCount} of ${capacity} servers`}
      role="meter"
    >
      <div className="job-progress-bar" style={{ borderRadius: 2 }}>
        <div
          className="job-progress-fill"
          style={{
            width: `${pct}%`,
            background: barColor,
          }}
        />
      </div>
      <p className="server-subtitle" style={{ marginTop: "0.25rem" }}>
        {serverCount} / {capacity} servers{capacity > 0 ? ` · ${pct}%` : ""}
      </p>
    </div>
  );
}

type LoadState = "idle" | "loading" | "ready" | "error";

export function NodesPage() {
  const theme = useAppTheme();
  const screenshotScenario = useScreenshotScenario();
  const {
    controllerConfigured,
    remoteAuthAvailable,
    sessionReady,
    enabled: remoteAccessEnabled,
  } = useRemoteAccessState();
  const scenarioNodes = screenshotScenario?.remoteNodes;
  const showRemoteAccessCallout =
    !screenshotScenario && controllerConfigured && sessionReady && !remoteAccessEnabled;

  const [loadState, setLoadState] = useState<LoadState>(
    scenarioNodes !== undefined ? "ready" : "idle",
  );
  const [nodes, setNodes] = useState<RemoteNode[]>(scenarioNodes ?? []);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    // Scenario override always wins — no API call needed.
    if (scenarioNodes !== undefined) {
      startTransition(() => {
        setNodes(scenarioNodes);
        setLoadState("ready");
        setLoadError(null);
      });
      return;
    }

    if (!remoteAccessEnabled) {
      startTransition(() => {
        setNodes([]);
        setLoadError(null);
        setLoadState("idle");
      });
      return;
    }

    setLoadState("loading");
    getRemoteApiClient()
      .listNodes()
      .then((result) => {
        startTransition(() => {
          setNodes(result);
          setLoadState("ready");
        });
      })
      .catch((err: unknown) => {
        startTransition(() => {
          setLoadError(errorMessage(err, "Failed to load nodes."));
          setLoadState("error");
        });
      });
  }, [remoteAccessEnabled, scenarioNodes]);

  const onlineCount = nodes.filter((n) => n.status === "online").length;
  const degradedCount = nodes.filter((n) => n.status === "degraded").length;
  const offlineCount = nodes.filter((n) => n.status === "offline").length;
  const totalServers = nodes.reduce((sum, n) => sum + n.serverCount, 0);
  const totalCapacity = nodes.reduce((sum, n) => sum + n.capacity, 0);
  const heroArt = theme === "light" ? nodesClusterMapLight : nodesClusterMap;
  const showControllerMetrics = scenarioNodes !== undefined || loadState === "ready";

  return (
    <div className="page-stack">
      <section className="panel">
        <p className="eyebrow">Infrastructure</p>
        <h2>Remote Nodes</h2>
        <p className="panel-copy">
          Connect your own machines over SSH or manage nodes through the Sector Alpha controller.
          Open a machine to operate its game servers.
        </p>
      </section>

      <SshMachinesSection />

      <section className="module-hero" aria-label="Nodes page banner">
        <img
          alt="Network cluster map illustration for remote node management."
          className="module-hero-image"
          src={heroArt}
          style={{ objectPosition: "center center" }}
        />
        <div className="module-hero-overlay">
          <div className="module-brand-row">
            <span className="module-brand-mark module-brand-mark-cyan">NOD</span>
            <span className="module-brand-caption">Controller nodes</span>
          </div>
          <p className="eyebrow">Cluster Overview</p>
          <h3>Node Fleet</h3>
          <p className="panel-copy">
            Health and capacity for nodes managed through the Sector Alpha controller.
          </p>
        </div>
        <p className="module-hero-credit">First-party operations artwork stored in this repository.</p>
      </section>

      <section className="panel page-stack">
        {!controllerConfigured && scenarioNodes === undefined ? (
          <p className="panel-copy">Controller is not configured. SSH connections are managed separately in the desktop app.</p>
        ) : null}
        {showRemoteAccessCallout ? (
          <RemoteAccessCallout
            title="Sign In For Remote Node Access"
            message={remoteAuthAvailable
              ? "Sign in through Alpha Platform on the Session & Auth page to load node health and capacity from alphagsm-controller."
              : "Desktop sign-in is not configured yet. Open Session & Auth to review the current remote session setup before loading nodes."
            }
            to="/session"
          />
        ) : null}

        {loadState === "loading" ? (
          <div className="status-banner" role="status">
            Loading remote node data&hellip;
          </div>
        ) : null}

        {loadState === "error" ? (
          <div className="status-banner status-banner-error" role="alert">
            {loadError ?? "Failed to load remote nodes."}
          </div>
        ) : null}

        {showControllerMetrics ? (
          <div className="stats-grid">
            <StatCard
              label="Online"
              value={onlineCount}
              detail="Nodes reporting healthy"
              tone={onlineCount > 0 ? "success" : "default"}
            />
            <StatCard
              label="Degraded"
              value={degradedCount}
              detail="Nodes with reduced capacity"
              tone={degradedCount > 0 ? "warning" : "default"}
            />
            <StatCard
              label="Offline"
              value={offlineCount}
              detail="Unreachable nodes"
              tone={offlineCount > 0 ? "error" : "default"}
            />
            <StatCard
              label="Servers"
              value={`${totalServers} / ${totalCapacity}`}
              detail="Hosted across all nodes"
              tone="default"
            />
          </div>
        ) : null}

        {nodes.length > 0 ? (
          <div className="detail-grid">
            {nodes.map((node) => (
              <article className="detail-card" key={node.id}>
                <div className="server-card-header">
                  <div>
                    <p className="eyebrow">{node.region}</p>
                    <h3>{node.name}</h3>
                    <p className="server-subtitle">{node.id}</p>
                  </div>
                  <span
                    className={`pill${node.status === "online" ? "" : " pill-warn"}`}
                  >
                    {nodeStatusLabel(node.status)}
                  </span>
                </div>

                <NodeCapacityBar serverCount={node.serverCount} capacity={node.capacity} />

                <dl className="detail-list">
                  <div>
                    <dt>Runtime</dt>
                    <dd>
                      {node.runtimeBackend === "docker" ? "Docker" : node.runtimeBackend}
                    </dd>
                  </div>
                  <div>
                    <dt>Endpoint</dt>
                    <dd style={{ wordBreak: "break-all" }}>{node.apiEndpoint}</dd>
                  </div>
                  <div>
                    <dt>Updated</dt>
                    <dd>{new Date(node.updatedAt).toLocaleString()}</dd>
                  </div>
                </dl>

                <StatCard
                  label="Health"
                  value={nodeStatusLabel(node.status)}
                  tone={nodeStatusTone(node.status)}
                  detail={`${node.serverCount} server${node.serverCount !== 1 ? "s" : ""} hosted`}
                />
              </article>
            ))}
          </div>
        ) : null}
      </section>

    </div>
  );
}
