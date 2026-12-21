import { GeneralSettingsPage } from "../features/settings/GeneralSettingsPage";
import { ServerAccessPage } from "../features/access/ServerAccessPage";
import type { RouteObject } from "react-router-dom";
import jobsProgressLanes from "../assets/page-art/jobs-progress-lanes.svg";
import { BackupsPage } from "../features/backups/BackupsPage";
import { ConfigPage } from "../features/config/ConfigPage";
import { JobsPage } from "../features/jobs/JobsPage";
import { ModsPage } from "../features/mods/ModsPage";
import { NodesPage } from "../features/nodes/NodesPage";
import { SshServerActions } from "../features/nodes/SshServerActions";
import { OverviewPage } from "../features/overview/OverviewPage";
import { SessionPage } from "../features/session/SessionPage";
import { ServerCreatePage } from "../features/servers/ServerCreatePage";
import { ServerDetailPage } from "../features/servers/ServerDetailPage";
import { SetupPage } from "../features/setup/SetupPage";
import { GamesPage } from "../features/servers/GamesPage";
import { ServersPage } from "../features/servers/ServersPage";

export type AppSection = {
  path: string;
  navLabel: string;
  pageTitle: string;
  summary: string;
};

function PlaceholderPage({
  title,
  summary,
  eyebrow = "Local-first MVP",
  heroTitle,
  heroSummary,
  heroArtSrc,
  heroMark,
  heroCaption,
}: {
  title: string;
  summary: string;
  eyebrow?: string;
  heroTitle?: string;
  heroSummary?: string;
  heroArtSrc?: string;
  heroMark?: string;
  heroCaption?: string;
}) {
  return (
    <section className="panel page-stack">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2>{title}</h2>
        <p className="panel-copy">{summary}</p>
      </div>
      {heroArtSrc ? (
        <section className="module-hero" aria-label={`${title} banner`}>
          <img
            alt={`${title} illustration.`}
            className="module-hero-image"
            src={heroArtSrc}
            style={{ objectPosition: "center center" }}
          />
          <div className="module-hero-overlay">
            <div className="module-brand-row">
              <span className="module-brand-mark module-brand-mark-cyan">{heroMark ?? "OPS"}</span>
              <span className="module-brand-caption">{heroCaption ?? "Operations"}</span>
            </div>
            <p className="eyebrow">Preview Surface</p>
            <h3>{heroTitle ?? title}</h3>
            <p className="panel-copy">{heroSummary ?? summary}</p>
          </div>
          <p className="module-hero-credit">First-party operations artwork stored in this repository.</p>
        </section>
      ) : null}
    </section>
  );
}

export const appSections: AppSection[] = [
  { path: "/settings", navLabel: "General settings", pageTitle: "General settings", summary: "Choose installation folders, appearance and app update preferences." },
  {
    path: "/",
    navLabel: "Library",
    pageTitle: "Server Library",
    summary: "Open a server or download a new one.",
  },
  {
    path: "/setup",
    navLabel: "Computer setup",
    pageTitle: "Set up this computer",
    summary: "Prepare your computer to host game servers.",
  },
  {
    path: "/games",
    navLabel: "Browse games",
    pageTitle: "Browse games",
    summary: "Find a game for your machine.",
  },
  {
    path: "/overview",
    navLabel: "Overview",
    pageTitle: "Operations Overview",
    summary:
      "Monitor the local environment, active servers, and current operating posture.",
  },
  {
    path: "/servers",
    navLabel: "Servers",
    pageTitle: "Server Fleet",
    summary:
      "Inspect local game servers and prepare the operations surface for lifecycle actions.",
  },
  {
    path: "/jobs",
    navLabel: "Jobs & Progress",
    pageTitle: "Active Job Feed",
    summary:
      "Track queued work, live progress, and normalized job output in one place.",
  },
  {
    path: "/backups",
    navLabel: "Backups",
    pageTitle: "Server Backups",
    summary:
      "Trigger backup and restore operations and monitor their progress live.",
  },
  {
    path: "/mods",
    navLabel: "Mods & Plugins",
    pageTitle: "Mod Management",
    summary:
      "Inspect installed mods, apply pending changes, and clean up unused plugins.",
  },
  {
    path: "/config",
    navLabel: "Runtime & Config",
    pageTitle: "Runtime Configuration",
    summary:
      "Expose runtime state and AlphaGSM configuration behind a shared app shell.",
  },
  {
    path: "/session",
    navLabel: "Session",
    pageTitle: "Remote Session",
    summary:
      "Authenticate the desktop app with Alpha Platform so remote requests can flow through the controller.",
  },
  {
    path: "/nodes",
    navLabel: "Nodes",
    pageTitle: "Remote Node Fleet",
    summary:
      "View and manage the remote AlphaGSM node fleet connected to this account.",
  },
];

export const appRoutes: RouteObject[] = [
  { path: "/settings/server-access", element: <ServerAccessPage /> },
  ...appSections.map((section) => ({
    path: section.path,
    element: resolveRouteElement(section),
  })),
  {
    path: "/servers/create",
    element: <ServerCreatePage />,
  },
  {
    path: "/servers/:serverId",
    element: <ServerDetailPage />,
  },
  {
    path: "/nodes/ssh/:nodeId/servers/:serverId",
    element: <SshServerActions />,
  },
];

function resolveRouteElement(section: AppSection) {
  switch (section.path) {
    case "/settings":
      return <GeneralSettingsPage />;
    case "/overview":
      return <OverviewPage />;
    case "/setup":
      return <SetupPage />;
    case "/games":
      return <GamesPage />;
    case "/":
    case "/servers":
      return <ServersPage />;
    case "/config":
      return <ConfigPage />;
    case "/jobs":
      return <JobsPage />;
    case "/backups":
      return <BackupsPage />;
    case "/mods":
      return <ModsPage />;
    case "/nodes":
      return <NodesPage />;
    case "/session":
      return <SessionPage />;
    default:
      return (
        <PlaceholderPage
          summary={section.summary}
          title={section.pageTitle}
        />
      );
  }
}
