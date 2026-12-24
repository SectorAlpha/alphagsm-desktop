import { ServerTelemetryPanel } from "./ServerTelemetryPanel";
import { RegisteredServerDownload } from "../jobs/ActivityRecovery";
import { GameArtworkCredit, GameLogoCredit } from "./GameArtworkCredit";
import { useGameArtwork } from "./gamePictures";
import { GamePictureControls } from "./GamePictureControls";
import { useServerDisplayNames } from "./serverNames";
import { ServerJoinPanel } from "./ServerJoinPanel";
import { FirstStartWorld } from "./FirstStartWorld";
import { JobTimeline } from "../../components/JobTimeline";
import { useJobStream } from "../jobs/useJobStream";
import { useServerConnection } from "./useServerConnection";
import { listen } from "@tauri-apps/api/event";
import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { RemoteAccessCallout } from "../../components/RemoteAccessCallout";
import { useScreenshotScenario, type ScreenshotScenario } from "../demo/scenarios";
import {
  archiveLocalServerPath,
  createLocalServerSchedule,
  createLocalServerDirectory,
  createLocalServerFile,
  deleteLocalServerPath,
  deleteLocalServerSchedule,
  closeLocalServerConsoleSession,
  connectLocalServerConsole,
  markLocalServerConsoleReady,
  extractLocalServerArchive,
  moveLocalServerPath,
  removeLocalServerDesiredMod,
  readLocalServerActivity,
  readLocalServerDetails,
  readLocalServerFileContent,
  readLocalServerFiles,
  readLocalServerModuleCommands,
  readLocalServerModState,
  readLocalServerSchedules,
  readLocalServerSettings,
  resizeLocalServerConsoleSession,
  sendLocalServerConsoleInput,
  setLocalServerScheduleEnabled,
  type LocalConsoleExitEvent,
  type LocalConsoleLaunchResult,
  type LocalConsoleOutputEvent,
  type LocalServerActivityRecord,
  type LocalServerCommandResult,
  type LocalServerDetails,
  type LocalServerFileContent,
  type LocalServerFileListing,
  type LocalServerModuleCommand,
  type LocalServerModuleCommandsPayload,
  type LocalServerModuleCommandResult,
  type LocalServerModState,
  type LocalServerScheduleAction,
  type LocalServerScheduleRecord,
  type LocalServerSetting,
  type LocalServerSettingsPayload,
  runLocalServerCommand,
  runLocalServerModuleCommand,
  type MirroredServerCommandName,
  updateLocalServerFile,
  uploadLocalServerFile,
  writeLocalServerSetting,
} from "../local/api";
import { useLocalEnvironment, type LocalEnvironmentState } from "../local/useLocalEnvironment";
import {
  getRemoteApiClient,
  type RemoteServerFileContent,
  type RemoteServerDetails,
} from "../../platform/remoteApi";
import { isTauriRuntime } from "../../platform/runtime";
import { serverIdentity } from "./serverTargets";
import { useRemoteAccessState } from "../../platform/useRemoteAccessState";
import {
  loadServerBannerOverrides,
  subscribeServerBannerOverrides,
  updateServerBannerOverride,
  resolveServerVisualSummary,
  type ServerBannerOverrides,
} from "./serverVisuals";
import { errorMessage } from "../../platform/errors";
import { commandFailureHeadline } from "../jobs/jobFailure";
import { describeConsoleExit } from "./consoleExit";

const SERVER_ACTIONS: Array<{
  command: MirroredServerCommandName;
  label: string;
}> = [
  { command: "status", label: "Status" },
  { command: "info", label: "Info" },
  { command: "logs", label: "Logs" },
  { command: "doctor", label: "Doctor" },
  { command: "start", label: "Start" },
  { command: "stop", label: "Stop" },
  { command: "restart", label: "Restart" },
];

/** Local commands that run as tracked jobs, so they appear in Downloads & Activity. */
const JOB_SERVER_COMMANDS: ReadonlySet<MirroredServerCommandName> = new Set(["start", "stop", "restart"]);

const MOD_ACTIONS = [
  { value: "list", label: "List Mods" },
  { value: "apply", label: "Apply Mods" },
  { value: "cleanup", label: "Cleanup Mods" },
] as const;

const CONSOLE_OUTPUT_EVENT = "alphagsm-console-output";
const CONSOLE_EXIT_EVENT = "alphagsm-console-exit";
const MAX_CONSOLE_OUTPUT_CHARS = 120_000;
const CONSOLE_HEIGHT_STORAGE_PREFIX = "alphagsm.serverDetail.consoleViewportHeight";
const CONSOLE_WIDTH_STORAGE_PREFIX = "alphagsm.serverDetail.consoleViewportWidth";
const DEFAULT_CONSOLE_VIEWPORT_HEIGHT = 192;
const MIN_CONSOLE_VIEWPORT_HEIGHT = 160;
const MAX_CONSOLE_VIEWPORT_HEIGHT = 720;
const DEFAULT_CONSOLE_VIEWPORT_WIDTH = 0; // 0 = fill container
const MIN_CONSOLE_VIEWPORT_WIDTH = 480;
const MAX_CONSOLE_VIEWPORT_WIDTH = 2400;

const CONSOLE_SIZE_PRESETS = [
  { label: "Compact", height: 160, width: 0 },
  { label: "Balanced", height: 320, width: 0 },
  { label: "Large", height: 560, width: 0 },
] as const;

function consoleHeightStorageKey(serverId: string | undefined) {
  return serverId
    ? `${CONSOLE_HEIGHT_STORAGE_PREFIX}.${serverId}`
    : CONSOLE_HEIGHT_STORAGE_PREFIX;
}

function consoleWidthStorageKey(serverId: string | undefined) {
  return serverId
    ? `${CONSOLE_WIDTH_STORAGE_PREFIX}.${serverId}`
    : CONSOLE_WIDTH_STORAGE_PREFIX;
}

function appendConsoleOutput(current: string, chunk: string) {
  const next = `${current}${chunk}`;
  if (next.length <= MAX_CONSOLE_OUTPUT_CHARS) {
    return next;
  }

  return next.slice(next.length - MAX_CONSOLE_OUTPUT_CHARS);
}

function triggerTextDownload(fileName: string, content: string) {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    throw new Error("File download is not available in this runtime.");
  }

  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
}

function estimateConsoleSize(element: HTMLElement | null) {
  if (!element) {
    return { cols: 120, rows: 36 };
  }

  return {
    cols: Math.max(60, Math.floor(element.clientWidth / 8.4)),
    rows: Math.max(18, Math.floor(element.clientHeight / 18)),
  };
}

function clampConsoleViewportHeight(value: number) {
  return Math.min(
    MAX_CONSOLE_VIEWPORT_HEIGHT,
    Math.max(MIN_CONSOLE_VIEWPORT_HEIGHT, Math.round(value)),
  );
}

function clampConsoleViewportWidth(value: number) {
  if (value === 0) {
    return 0;
  }

  return Math.min(
    MAX_CONSOLE_VIEWPORT_WIDTH,
    Math.max(MIN_CONSOLE_VIEWPORT_WIDTH, Math.round(value)),
  );
}

function loadConsoleViewportHeight(serverId: string | undefined) {
  if (typeof window === "undefined") {
    return DEFAULT_CONSOLE_VIEWPORT_HEIGHT;
  }

  try {
    const rawValue = window.localStorage.getItem(consoleHeightStorageKey(serverId));
    if (!rawValue) {
      return DEFAULT_CONSOLE_VIEWPORT_HEIGHT;
    }

    const parsed = Number(rawValue);
    return Number.isFinite(parsed)
      ? clampConsoleViewportHeight(parsed)
      : DEFAULT_CONSOLE_VIEWPORT_HEIGHT;
  } catch {
    return DEFAULT_CONSOLE_VIEWPORT_HEIGHT;
  }
}

function persistConsoleViewportHeight(height: number, serverId: string | undefined) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const key = consoleHeightStorageKey(serverId);
    const normalizedHeight = clampConsoleViewportHeight(height);
    if (normalizedHeight === DEFAULT_CONSOLE_VIEWPORT_HEIGHT) {
      window.localStorage.removeItem(key);
      return;
    }

    window.localStorage.setItem(key, String(normalizedHeight));
  } catch {
    // Ignore storage failures so the live console remains usable.
  }
}

function loadConsoleViewportWidth(serverId: string | undefined) {
  if (typeof window === "undefined") {
    return DEFAULT_CONSOLE_VIEWPORT_WIDTH;
  }

  try {
    const rawValue = window.localStorage.getItem(consoleWidthStorageKey(serverId));
    if (!rawValue) {
      return DEFAULT_CONSOLE_VIEWPORT_WIDTH;
    }

    const parsed = Number(rawValue);
    return Number.isFinite(parsed)
      ? clampConsoleViewportWidth(parsed)
      : DEFAULT_CONSOLE_VIEWPORT_WIDTH;
  } catch {
    return DEFAULT_CONSOLE_VIEWPORT_WIDTH;
  }
}

function persistConsoleViewportWidth(width: number, serverId: string | undefined) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const key = consoleWidthStorageKey(serverId);
    const normalizedWidth = clampConsoleViewportWidth(width);
    if (normalizedWidth === DEFAULT_CONSOLE_VIEWPORT_WIDTH) {
      window.localStorage.removeItem(key);
      return;
    }

    window.localStorage.setItem(key, String(normalizedWidth));
  } catch {
    // Ignore storage failures so the live console remains usable.
  }
}

type ModDesiredEntry = {
  source: string;
  index: number;
  requestedId: string;
  resolvedId: string | null;
  extra: string | null;
};

type ModInstalledEntry = {
  source: string;
  resolvedId: string;
  installedFiles: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getDesiredModKey(source: string, index: number) {
  return `${source}:${index}`;
}

function getDesiredModEntries(modState: LocalServerModState | null): ModDesiredEntry[] {
  if (!modState || !isRecord(modState.desired)) {
    return [];
  }

  return Object.entries(modState.desired).flatMap(([source, rawEntries]) => {
    if (!Array.isArray(rawEntries)) {
      return [];
    }

    return rawEntries.map((rawEntry, index) => {
      if (!isRecord(rawEntry)) {
        return {
          source,
          index,
          requestedId: String(rawEntry),
          resolvedId: null,
          extra: null,
        } satisfies ModDesiredEntry;
      }

      const requestedId =
        source === "workshop"
          ? String(rawEntry.workshop_id ?? rawEntry.requested_id ?? "")
          : String(rawEntry.requested_id ?? rawEntry.resolved_id ?? "");
      const resolvedId =
        typeof rawEntry.resolved_id === "string"
          ? rawEntry.resolved_id
          : source === "workshop" && requestedId
            ? `workshop.${requestedId}`
            : null;

      return {
        source,
        index,
        requestedId,
        resolvedId,
        extra:
          source === "curated"
            ? typeof rawEntry.channel === "string"
              ? rawEntry.channel
              : null
            : source === "url"
              ? typeof rawEntry.filename === "string"
                ? rawEntry.filename
                : null
              : null,
      } satisfies ModDesiredEntry;
    });
  });
}

function getInstalledModEntries(modState: LocalServerModState | null): ModInstalledEntry[] {
  if (!modState || !Array.isArray(modState.installed)) {
    return [];
  }

  return modState.installed.flatMap((rawEntry) => {
    if (!isRecord(rawEntry)) {
      return [];
    }

    return [
      {
        source: String(rawEntry.source_type ?? "unknown"),
        resolvedId: String(rawEntry.resolved_id ?? "unknown"),
        installedFiles: Array.isArray(rawEntry.installed_files)
          ? rawEntry.installed_files.map((entry) => String(entry))
          : [],
      } satisfies ModInstalledEntry,
    ];
  });
}

function buildModCommandArgs(source: string, identifier: string, extra: string) {
  const args = ["add", source, identifier.trim()];
  if (extra.trim()) {
    args.push(extra.trim());
  }
  return args;
}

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

function formatBackupRetention(maxAge: number, ageUnit: string) {
  if (maxAge <= 0) {
    return "Manual only";
  }

  const normalizedUnit = maxAge === 1 && ageUnit.endsWith("s") ? ageUnit.slice(0, -1) : ageUnit;
  return `Keep for ${maxAge} ${normalizedUnit}`;
}

function formatFileSize(sizeBytes: number | null) {
  if (sizeBytes === null || sizeBytes < 0) {
    return "Unknown";
  }

  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }

  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }

  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatPortValue(value: number | null) {
  return value === null ? "Unknown" : String(value);
}

function formatIsoTimestamp(value: string | null) {
  if (!value) {
    return "Not scheduled";
  }

  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Unknown" : date.toLocaleString();
}

function isArchivePath(path: string) {
  return path.toLowerCase().endsWith(".zip");
}

function buildArchiveDestinationPath(path: string) {
  return isArchivePath(path) ? `${path}.bundle.zip` : `${path}.zip`;
}

function buildExtractDestinationPath(path: string) {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function formatModifiedTimestamp(modifiedAtUnixMs: number | null) {
  if (modifiedAtUnixMs === null) {
    return "Unknown";
  }

  const date = new Date(modifiedAtUnixMs);
  return Number.isNaN(date.valueOf()) ? "Unknown" : date.toLocaleString();
}

function buildRelativeFilePath(basePath: string, name: string) {
  const trimmedName = name.trim().replace(/^\/+/, "");
  if (!trimmedName) {
    return "";
  }

  return basePath ? `${basePath}/${trimmedName}` : trimmedName;
}

function replacePathPrefix(currentPath: string, sourcePath: string, destinationPath: string) {
  if (currentPath === sourcePath) {
    return destinationPath;
  }

  return currentPath.startsWith(`${sourcePath}/`)
    ? `${destinationPath}${currentPath.slice(sourcePath.length)}`
    : currentPath;
}

function readTextUploadFile(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }

  return new Promise((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      reject(new Error("File uploads are not supported in this environment."));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      reject(new Error(`Failed to read ${file.name} as text.`));
    };
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(`Failed to read ${file.name} as text.`));
        return;
      }
      resolve(reader.result);
    };
    reader.readAsText(file);
  });
}

function createModuleCommandDrafts(commands: LocalServerModuleCommand[]): Record<string, string[]> {
  return commands.reduce<Record<string, string[]>>((drafts, command) => {
    drafts[command.name] = new Array<string>(
      command.requiredArguments.length + command.optionalArguments.length,
    ).fill("");
    return drafts;
  }, {});
}

function getAvailableModSources(modState: LocalServerModState | null): string[] {
  if (!modState || typeof modState.desired !== "object" || modState.desired === null) {
    return [];
  }

  return Object.keys(modState.desired as Record<string, unknown>);
}

function formatModSourceLabel(source: string) {
  switch (source) {
    case "curated":
      return "Curated / Manifest";
    case "url":
      return "Direct URL";
    case "gamebanana":
      return "GameBanana";
    case "moddb":
      return "Mod DB";
    case "workshop":
      return "Workshop";
    default:
      return source;
  }
}

function getModIdentifierLabel(source: string) {
  switch (source) {
    case "curated":
      return "Family or manifest id";
    case "url":
      return "Download URL";
    case "gamebanana":
      return "GameBanana item id";
    case "moddb":
      return "Mod DB page URL";
    case "workshop":
      return "Workshop id";
    default:
      return "Identifier";
  }
}

function getModExtraLabel(source: string) {
  switch (source) {
    case "curated":
      return "Channel override";
    case "url":
      return "Filename override";
    default:
      return "Extra";
  }
}

function sourceUsesExtraField(source: string) {
  return source === "curated" || source === "url";
}

const unusedLocalEnvironment: LocalEnvironmentState = {
  status: "ready", environment: null, error: null, refresh: async () => {},
};

type DetailAccess = Pick<ReturnType<typeof useRemoteAccessState>, "enabled" | "sessionReady" | "controllerConfigured" | "remoteAuthAvailable">;
type DetailSource = "local" | "controller";
const noRemoteAccess: DetailAccess = {
  enabled: false, sessionReady: true, controllerConfigured: false, remoteAuthAvailable: false,
};

function UnavailableDetail({ title, message, scenario = "" }: { title: string; message: string; scenario?: string }) {
  return <section className="panel page-stack">
    <h2>{title}</h2>
    <p className="panel-copy">{message}</p>
    <Link className="action-button action-button-secondary" to={`/servers${scenario}`}>Back to Library</Link>
  </section>;
}

function failedLabel(exitCode: number | null) {
  return exitCode === null ? "failed" : `failed, exit code ${exitCode}`;
}

export function ServerDetailPage() {
  const { serverId = "" } = useParams<{ serverId: string }>();
  const [params] = useSearchParams();
  const source = params.get("source");
  const fixture = useScreenshotScenario();
  // Mixed previews have only local detail payloads. A controller instance can
  // still show its inventory summary without borrowing a local record's data.
  const scenario = useMemo(() => fixture && source === "controller" && fixture.name !== "authed-remote"
    ? { ...fixture, serverDetails: {}, serverSettings: {}, serverModuleCommands: {}, serverModState: {},
        commandResults: {}, consoleLaunchResult: undefined }
    : fixture, [fixture, source]);
  if (source !== null && source !== "local" && source !== "controller") {
    return <UnavailableDetail title="Unknown server source" message="Choose an instance from your Library." />;
  }
  if (scenario) {
    const remote = source === "controller" || (source === null && scenario.name === "authed-remote");
    return <ServerDetailContents key={JSON.stringify([serverId, remote, scenario.name])} serverId={serverId}
      explicitSource={source} screenshotScenario={scenario} liveEnvironment={scenario.localEnvironmentState}
      access={noRemoteAccess} />;
  }
  if (source === "controller") return <ControllerDetailRoute key={serverId} serverId={serverId} />;
  if (source === "local") {
    return <LocalOrLegacyDetailRoute key={serverId} source="local" serverId={serverId} access={noRemoteAccess} />;
  }
  return <LegacyDetailRoute key={serverId} serverId={serverId} />;
}

function ControllerDetailRoute({ serverId }: { serverId: string }) {
  const access = useRemoteAccessState();
  if (access.controllerConfigured && !access.sessionReady) {
    return <p role="status" className="status-banner">Checking controller access…</p>;
  }
  if (!access.enabled) {
    return <section className="panel page-stack">
      <h2>Controller unavailable</h2>
      <p className="panel-copy">Connect your controller to open this instance.</p>
      <div className="button-row"><Link className="action-button" to="/session">Open Session &amp; Auth</Link>
        <Link className="action-button action-button-secondary" to="/servers">Back to Library</Link></div>
    </section>;
  }
  return <ServerDetailContents explicitSource="controller" serverId={serverId} access={access}
    liveEnvironment={unusedLocalEnvironment} screenshotScenario={null} />;
}

function LegacyDetailRoute({ serverId }: { serverId: string }) {
  const access = useRemoteAccessState();
  return <LocalOrLegacyDetailRoute serverId={serverId} source={null} access={access} />;
}

function LocalOrLegacyDetailRoute({ source, serverId, access }: {
  source: "local" | null;
  serverId: string;
  access: DetailAccess;
}) {
  const environment = useLocalEnvironment();
  if (source === null && environment.status === "loading" && !environment.environment) {
    return <p role="status" className="status-banner">Loading server inventory…</p>;
  }
  if (source === "local" && !environment.environment?.servers.some((entry) => entry.id === serverId)) {
    if (environment.status === "loading") return <p role="status" className="status-banner">Loading local server inventory…</p>;
    return <UnavailableDetail title="Local server unavailable" message={environment.error ?? "This instance could not be found on this machine."} />;
  }
  return <ServerDetailContents explicitSource={source} serverId={serverId} access={access}
    liveEnvironment={environment} screenshotScenario={null} />;
}

function ServerDetailContents({ serverId, explicitSource, access, liveEnvironment, screenshotScenario }: {
  serverId: string; explicitSource: DetailSource | null; access: DetailAccess;
  liveEnvironment: LocalEnvironmentState; screenshotScenario: ScreenshotScenario | null;
}) {
  const { controllerConfigured, remoteAuthAvailable, sessionReady: remoteSessionReady, enabled: remoteAccessEnabled } = access;
  const { status, environment, error, refresh } = liveEnvironment;
  const scenarioSearch = screenshotScenario
    ? `?scenario=${encodeURIComponent(screenshotScenario.name)}`
    : "";
  const remoteServer =
    screenshotScenario?.remoteServers.find((entry) => entry.id === serverId) ?? null;
  const localServer = explicitSource === "controller" ? null : environment?.servers.find((entry) => entry.id === serverId) ?? null;
  const liveRemoteEnabled = explicitSource !== "local" && !screenshotScenario && remoteAccessEnabled;
  const liveRemotePending =
    !screenshotScenario
    && controllerConfigured
    && !localServer
    && !remoteSessionReady;
  const showRemoteAccessCallout =
    !screenshotScenario
    && controllerConfigured
    && !localServer
    && remoteSessionReady
    && !remoteAccessEnabled;
  const isRemoteScenario = Boolean(screenshotScenario && (explicitSource === "controller" || (explicitSource !== "local" && screenshotScenario.name === "authed-remote")));
  const [liveRemoteServer, setLiveRemoteServer] = useState<RemoteServerDetails | null>(null);
  const isLiveRemoteDetail = !isRemoteScenario && !localServer && liveRemoteEnabled;
  const isRemoteDetail = explicitSource === "controller" || isRemoteScenario || isLiveRemoteDetail;
  const activeRemoteServer = isRemoteScenario ? remoteServer : liveRemoteServer;
  const remoteNodePlacement = isRemoteScenario ? null : liveRemoteServer?.nodeId ?? null;
  const remoteViewerPermissions = isRemoteScenario ? null : liveRemoteServer?.viewerPermissions;
  const server = isRemoteDetail ? activeRemoteServer : localServer;
  const [detailsStatus, setDetailsStatus] = useState<"idle" | "loading" | "error">(
    isRemoteDetail ? "idle" : "loading",
  );
  const [serverDetails, setServerDetails] = useState<LocalServerDetails | null>(
    screenshotScenario?.serverDetails[serverId ?? ""] ?? null,
  );
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [serverFilesPath, setServerFilesPath] = useState("");
  const [serverFilesStatus, setServerFilesStatus] = useState<"idle" | "loading" | "error">(
    screenshotScenario ? "idle" : "loading",
  );
  const [serverFiles, setServerFiles] = useState<LocalServerFileListing | null>(null);
  const [serverFilesError, setServerFilesError] = useState<string | null>(null);
  const [selectedRemoteFilePath, setSelectedRemoteFilePath] = useState<string | null>(null);
  const [selectedRemoteFileContent, setSelectedRemoteFileContent] =
    useState<RemoteServerFileContent | LocalServerFileContent | null>(null);
  const [selectedRemoteFileDraft, setSelectedRemoteFileDraft] = useState("");
  const [selectedRemoteFileStatus, setSelectedRemoteFileStatus] = useState<
    "idle" | "loading" | "error"
  >("idle");
  const [selectedRemoteFileError, setSelectedRemoteFileError] = useState<string | null>(null);
  const [remoteFileActionStatus, setRemoteFileActionStatus] = useState<"idle" | "working">(
    "idle",
  );
  const [remoteFileActionMessage, setRemoteFileActionMessage] = useState<string | null>(null);
  const [remoteFileActionError, setRemoteFileActionError] = useState<string | null>(null);
  const [moveSourcePath, setMoveSourcePath] = useState("");
  const [moveDestinationPath, setMoveDestinationPath] = useState("");
  const [archiveSourcePath, setArchiveSourcePath] = useState("");
  const [archiveDestinationPath, setArchiveDestinationPath] = useState("");
  const [extractArchivePath, setExtractArchivePath] = useState("");
  const [extractDestinationPath, setExtractDestinationPath] = useState("");
  const [newRemoteDirectoryName, setNewRemoteDirectoryName] = useState("");
  const [newRemoteFileName, setNewRemoteFileName] = useState("");
  const [newRemoteFileDraft, setNewRemoteFileDraft] = useState("");
  const [consoleStatus, setConsoleStatus] = useState<"idle" | "launching">("idle");
  const [consoleMessage, setConsoleMessage] = useState<string | null>(null);
  const [consoleError, setConsoleError] = useState<string | null>(null);
  const [consoleSession, setConsoleSession] = useState<LocalConsoleLaunchResult | null>(
    screenshotScenario?.consoleLaunchResult ?? null,
  );
  const [consoleConnected, setConsoleConnected] = useState(
    Boolean(screenshotScenario?.consoleLaunchResult),
  );
  const [consoleOutput, setConsoleOutput] = useState(
    screenshotScenario?.commandResults?.logs?.stdout ?? "",
  );
  const [consoleViewportHeight, setConsoleViewportHeight] = useState(() =>
    loadConsoleViewportHeight(serverId),
  );
  const [consoleViewportWidth, setConsoleViewportWidth] = useState(() =>
    loadConsoleViewportWidth(serverId),
  );
  const [reloadToken, setReloadToken] = useState(0);
  const [consoleInput, setConsoleInput] = useState("");
  const [consoleInputStatus, setConsoleInputStatus] = useState<"idle" | "sending">("idle");
  const consoleViewportRef = useRef<HTMLPreElement | null>(null);
  // The live session's id, its listener teardown and its raw output for the exit reason.
  const consoleSessionIdRef = useRef<string | null>(null);
  const consoleUnlistenRef = useRef<(() => void) | null>(null);
  const consoleTranscriptRef = useRef("");
  const pageMountedRef = useRef(true);
  const [commandStatus, setCommandStatus] = useState<"idle" | "running">("idle");
  const [commandResult, setCommandResult] = useState<LocalServerCommandResult | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const { report: connectionReport, checking: connectionChecking, error: connectionError, check: checkServerConnection } = useServerConnection(
    JSON.stringify([isRemoteDetail ? "controller" : "local", serverId, localServer?.path ?? null]),
    serverId,
    Boolean(localServer && !isRemoteDetail && !screenshotScenario),
  );
  const { state: actionJobState, startServerJob } = useJobStream();
  const actionJob = actionJobState.job?.serverId === serverId ? actionJobState.job : null;
  const actionJobRunning = actionJobState.isRunning && actionJob !== null;
  const actionBusy = commandStatus === "running" || actionJobRunning;
  const checkedActionJob = useRef<string | null>(null);
  useEffect(() => {
    if (!actionJob || actionJobRunning || checkedActionJob.current === actionJob.id) return;
    checkedActionJob.current = actionJob.id;
    if (actionJob.status === "completed" || actionJob.status === "failed" || actionJob.status === "cancelled") void checkServerConnection();
  }, [actionJob, actionJobRunning, checkServerConnection]);
  const [sendInput, setSendInput] = useState("");
  const [settingsStatus, setSettingsStatus] = useState<"idle" | "loading" | "error">(
    isRemoteDetail ? "idle" : "loading",
  );
  const [settingsModuleId, setSettingsModuleId] = useState<string | null>(
    screenshotScenario?.serverSettings?.[serverId ?? ""]?.moduleId ?? null,
  );
  const [serverSettings, setServerSettings] = useState<LocalServerSetting[]>(
    screenshotScenario?.serverSettings?.[serverId ?? ""]?.settings ?? [],
  );
  const [settingsDrafts, setSettingsDrafts] = useState<Record<string, string>>({});
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [savingSettingKey, setSavingSettingKey] = useState<string | null>(null);
  const [moduleCommandsStatus, setModuleCommandsStatus] = useState<
    "idle" | "loading" | "error"
  >(isRemoteDetail ? "idle" : "loading");
  const [moduleCommandsModuleId, setModuleCommandsModuleId] = useState<string | null>(null);
  const [moduleCommands, setModuleCommands] = useState<LocalServerModuleCommand[]>([]);
  const [moduleCommandDrafts, setModuleCommandDrafts] = useState<Record<string, string[]>>({});
  const [moduleCommandError, setModuleCommandError] = useState<string | null>(null);
  const [moduleCommandResult, setModuleCommandResult] =
    useState<LocalServerModuleCommandResult | null>(null);
  const [runningModuleCommand, setRunningModuleCommand] = useState<string | null>(null);
  const [activityStatus, setActivityStatus] = useState<"idle" | "loading" | "error">("idle");
  const [activityRecords, setActivityRecords] = useState<LocalServerActivityRecord[]>([]);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [schedulesStatus, setSchedulesStatus] = useState<"idle" | "loading" | "error">("idle");
  const [scheduleRecords, setScheduleRecords] = useState<LocalServerScheduleRecord[]>([]);
  const [schedulesError, setSchedulesError] = useState<string | null>(null);
  const [scheduleMessage, setScheduleMessage] = useState<string | null>(null);
  const [scheduleMutationStatus, setScheduleMutationStatus] = useState<"idle" | "working">("idle");
  const [scheduleName, setScheduleName] = useState("");
  const [scheduleAction, setScheduleAction] = useState<LocalServerScheduleAction>("restart");
  const [scheduleCadence, setScheduleCadence] = useState("");
  const [scheduleCommand, setScheduleCommand] = useState("");
  const [modAddSource, setModAddSource] = useState("curated");
  const [modIdentifier, setModIdentifier] = useState("");
  const [modExtra, setModExtra] = useState("");
  const [editingDesiredMod, setEditingDesiredMod] = useState<ModDesiredEntry | null>(null);
  const [mutatingDesiredMod, setMutatingDesiredMod] = useState<string | null>(null);
  const [modMessage, setModMessage] = useState<string | null>(null);
  const [modStateStatus, setModStateStatus] = useState<"idle" | "loading" | "error">(
    isRemoteDetail ? "idle" : "loading",
  );
  const [modState, setModState] = useState<LocalServerModState | null>(
    screenshotScenario?.serverModState?.[serverId ?? ""] ?? null,
  );
  const [modStateError, setModStateError] = useState<string | null>(null);
  const [bannerOverrides, setBannerOverrides] = useState<ServerBannerOverrides>({});
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const fileRootPath = serverDetails?.directory ?? null;
  const canViewActivity =
    !screenshotScenario && (!isRemoteDetail || Boolean(remoteViewerPermissions?.canViewActivity));
  const canManageSchedules =
    !screenshotScenario && isRemoteDetail && Boolean(remoteViewerPermissions?.canManageSchedules);
  const canManageFiles =
    !screenshotScenario &&
    Boolean(fileRootPath) &&
    (!isRemoteDetail || Boolean(remoteViewerPermissions?.canManageFiles));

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
    startTransition(() => {
      setConsoleStatus("idle");
      setConsoleMessage(null);
      setConsoleError(null);
      setConsoleSession(screenshotScenario?.consoleLaunchResult ?? null);
      setConsoleConnected(Boolean(screenshotScenario?.consoleLaunchResult));
      setConsoleOutput(screenshotScenario?.commandResults?.logs?.stdout ?? "");
      setConsoleInput("");
      setConsoleInputStatus("idle");
    });
  }, [screenshotScenario, serverId]);

  useEffect(() => {
    if (!consoleViewportRef.current) {
      return;
    }

    consoleViewportRef.current.scrollTop = consoleViewportRef.current.scrollHeight;
  }, [consoleOutput]);

  useEffect(() => {
    persistConsoleViewportHeight(consoleViewportHeight, serverId);
  }, [consoleViewportHeight, serverId]);

  useEffect(() => {
    persistConsoleViewportWidth(consoleViewportWidth, serverId);
  }, [consoleViewportWidth, serverId]);

  useEffect(() => {
    if (!consoleSession || !consoleViewportRef.current || typeof ResizeObserver === "undefined") {
      return;
    }

    const viewportElement = consoleViewportRef.current;
    const syncConsoleSize = () => {
      const nextHeight = clampConsoleViewportHeight(viewportElement.clientHeight);
      setConsoleViewportHeight((current) => (current === nextHeight ? current : nextHeight));

      const nextWidth = clampConsoleViewportWidth(viewportElement.clientWidth) === viewportElement.clientWidth
        ? 0
        : clampConsoleViewportWidth(viewportElement.clientWidth);
      setConsoleViewportWidth((current) => (current === nextWidth ? current : nextWidth));

      if (!consoleConnected || screenshotScenario || !isTauriRuntime()) {
        return;
      }

      const { cols, rows } = estimateConsoleSize(viewportElement);
      void resizeLocalServerConsoleSession(consoleSession.sessionId, cols, rows).catch(
        () => undefined,
      );
    };

    const resizeObserver = new ResizeObserver(() => {
      syncConsoleSize();
    });

    resizeObserver.observe(viewportElement);
    syncConsoleSize();

    return () => {
      resizeObserver.disconnect();
    };
  }, [consoleConnected, consoleSession, screenshotScenario]);

  useEffect(() => {
    if (!serverId) {
      return;
    }

    if (screenshotScenario?.serverSettings?.[serverId]) {
      const payload = screenshotScenario.serverSettings[serverId];
      startTransition(() => {
        setServerSettings(payload.settings);
        setSettingsModuleId(payload.moduleId);
        setSettingsDrafts(
          Object.fromEntries(
            payload.settings.map((setting) => [setting.canonicalKey, setting.displayValue]),
          ),
        );
        setSettingsStatus("idle");
        setSettingsError(null);
      });
      return;
    }

    if (screenshotScenario || (!isRemoteDetail && !environment?.alphagsmInstalled)) {
      startTransition(() => {
        setServerSettings([]);
        setSettingsModuleId(null);
        setSettingsDrafts({});
        setSettingsStatus("idle");
        setSettingsError(null);
      });
      return;
    }

    let active = true;
    startTransition(() => {
      setSettingsStatus("loading");
      setSettingsError(null);
    });

    void (async () => {
      try {
        const payload: LocalServerSettingsPayload = isRemoteDetail
          ? await getRemoteApiClient().readServerSettings(serverId)
          : await readLocalServerSettings(serverId);
        if (!active) {
          return;
        }

        startTransition(() => {
          setServerSettings(payload.settings);
          setSettingsModuleId(payload.moduleId);
          setSettingsDrafts(
            Object.fromEntries(
              payload.settings.map((setting) => [setting.canonicalKey, setting.displayValue]),
            ),
          );
          setSettingsStatus("idle");
          setSettingsError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        startTransition(() => {
          setServerSettings([]);
          setSettingsModuleId(null);
          setSettingsDrafts({});
          setSettingsStatus("error");
          setSettingsError(
            errorMessage(loadError, isRemoteDetail ? "Failed to load remote server settings." : "Failed to load schema-backed AlphaGSM settings."),
          );
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [environment?.alphagsmInstalled, isRemoteDetail, screenshotScenario, serverId]);

  useEffect(() => {
    if (!serverId || !canViewActivity) {
      startTransition(() => {
        setActivityRecords([]);
        setActivityStatus("idle");
        setActivityError(null);
      });
      return;
    }

    if (screenshotScenario || (!isRemoteDetail && !environment?.alphagsmInstalled)) {
      startTransition(() => {
        setActivityRecords([]);
        setActivityStatus("idle");
        setActivityError(null);
      });
      return;
    }

    let active = true;
    startTransition(() => {
      setActivityStatus("loading");
      setActivityError(null);
    });

    void (async () => {
      try {
        const payload = isRemoteDetail
          ? await getRemoteApiClient().readServerActivity(serverId)
          : await readLocalServerActivity(serverId);
        if (!active) {
          return;
        }

        startTransition(() => {
          setActivityRecords(Array.isArray(payload) ? payload : []);
          setActivityStatus("idle");
          setActivityError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        startTransition(() => {
          setActivityRecords([]);
          setActivityStatus("error");
          setActivityError(
            errorMessage(loadError, "Failed to load activity history."),
          );
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [canViewActivity, environment?.alphagsmInstalled, isRemoteDetail, reloadToken, serverId]);

  useEffect(() => {
    if (!serverId || !canManageSchedules) {
      startTransition(() => {
        setScheduleRecords([]);
        setSchedulesStatus("idle");
        setSchedulesError(null);
      });
      return;
    }

    if (screenshotScenario || (!isRemoteDetail && !environment?.alphagsmInstalled)) {
      startTransition(() => {
        setScheduleRecords([]);
        setSchedulesStatus("idle");
        setSchedulesError(null);
      });
      return;
    }

    let active = true;
    startTransition(() => {
      setSchedulesStatus("loading");
      setSchedulesError(null);
    });

    void (async () => {
      try {
        const payload = isRemoteDetail
          ? await getRemoteApiClient().readServerSchedules(serverId)
          : await readLocalServerSchedules(serverId);
        if (!active) {
          return;
        }

        startTransition(() => {
          setScheduleRecords(Array.isArray(payload) ? payload : []);
          setSchedulesStatus("idle");
          setSchedulesError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        startTransition(() => {
          setScheduleRecords([]);
          setSchedulesStatus("error");
          setSchedulesError(
            errorMessage(loadError, "Failed to load schedules."),
          );
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [canManageSchedules, environment?.alphagsmInstalled, isRemoteDetail, reloadToken, serverId]);

  useEffect(() => {
    const sources = getAvailableModSources(modState);
    if (sources.length === 0) {
      return;
    }

    if (!sources.includes(modAddSource)) {
      setModAddSource(sources[0]);
      setModExtra("");
    }
  }, [modAddSource, modState]);

  useEffect(() => {
    if (!serverId) {
      return;
    }

    const scenarioModState = screenshotScenario?.serverModState?.[serverId];
    if (scenarioModState) {
      startTransition(() => {
        setModState(scenarioModState);
        setModStateStatus("idle");
        setModStateError(null);
      });
      return;
    }

    if (screenshotScenario || (!isRemoteDetail && !environment?.alphagsmInstalled)) {
      startTransition(() => {
        setModState(null);
        setModStateStatus("idle");
        setModStateError(null);
      });
      return;
    }

    let active = true;
    startTransition(() => {
      setModStateStatus("loading");
      setModStateError(null);
    });

    void (async () => {
      try {
        const payload = isRemoteDetail
          ? await getRemoteApiClient().readServerModState(serverId)
          : await readLocalServerModState(serverId);
        if (!active) {
          return;
        }

        startTransition(() => {
          setModState(payload);
          setModStateStatus("idle");
          setModStateError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        startTransition(() => {
          setModState(null);
          setModStateStatus("error");
          setModStateError(
            errorMessage(loadError, isRemoteDetail ? "Failed to load remote mod state." : "Failed to load AlphaGSM mod state."),
          );
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [environment?.alphagsmInstalled, isRemoteDetail, screenshotScenario, serverId]);

  useEffect(() => {
    if (!serverId) {
      return;
    }

    const scenarioPayload = screenshotScenario?.serverModuleCommands?.[serverId];
    if (scenarioPayload) {
      startTransition(() => {
        setModuleCommandsModuleId(scenarioPayload.moduleId);
        setModuleCommands(scenarioPayload.commands);
        setModuleCommandDrafts(createModuleCommandDrafts(scenarioPayload.commands));
        setModuleCommandsStatus("idle");
        setModuleCommandError(null);
      });
      return;
    }

    if (screenshotScenario || (!isRemoteDetail && !environment?.alphagsmInstalled)) {
      startTransition(() => {
        setModuleCommandsModuleId(null);
        setModuleCommands([]);
        setModuleCommandDrafts({});
        setModuleCommandsStatus("idle");
        setModuleCommandError(null);
      });
      return;
    }

    let active = true;
    startTransition(() => {
      setModuleCommandsStatus("loading");
      setModuleCommandError(null);
    });

    void (async () => {
      try {
        const payload: LocalServerModuleCommandsPayload = isRemoteDetail
          ? await getRemoteApiClient().readServerModuleCommands(serverId)
          : await readLocalServerModuleCommands(serverId);
        if (!active) {
          return;
        }

        startTransition(() => {
          setModuleCommandsModuleId(payload.moduleId);
          setModuleCommands(payload.commands);
          setModuleCommandDrafts(createModuleCommandDrafts(payload.commands));
          setModuleCommandsStatus("idle");
          setModuleCommandError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        startTransition(() => {
          setModuleCommandsModuleId(null);
          setModuleCommands([]);
          setModuleCommandDrafts({});
          setModuleCommandsStatus("error");
          setModuleCommandError(
            errorMessage(loadError, isRemoteDetail ? "Failed to load remote module commands." : "Failed to load module-specific AlphaGSM commands."),
          );
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [environment?.alphagsmInstalled, isRemoteDetail, screenshotScenario, serverId]);

  useEffect(() => {
    setServerFilesPath("");
    setSelectedRemoteFilePath(null);
    setSelectedRemoteFileContent(null);
    setSelectedRemoteFileDraft("");
    setSelectedRemoteFileStatus("idle");
    setSelectedRemoteFileError(null);
    setRemoteFileActionStatus("idle");
    setRemoteFileActionMessage(null);
    setRemoteFileActionError(null);
    setMoveSourcePath("");
    setMoveDestinationPath("");
    setNewRemoteDirectoryName("");
    setNewRemoteFileName("");
    setNewRemoteFileDraft("");
    setScheduleMessage(null);
    setSchedulesError(null);
    setScheduleName("");
    setScheduleAction("restart");
    setScheduleCadence("");
    setScheduleCommand("");
  }, [serverId]);

  useEffect(() => {
    if (!serverId) {
      return;
    }

    if (screenshotScenario) {
      startTransition(() => {
        setLiveRemoteServer(null);
        setServerDetails(screenshotScenario.serverDetails[serverId] ?? null);
        setDetailsStatus("idle");
        setDetailsError(null);
      });
      return;
    }

    if (liveRemotePending) {
      startTransition(() => {
        setLiveRemoteServer(null);
        setServerDetails(null);
        setDetailsStatus("loading");
        setDetailsError(null);
      });
      return;
    }

    if (!localServer && !liveRemoteEnabled) {
      startTransition(() => {
        setLiveRemoteServer(null);
        setServerDetails(null);
        setDetailsStatus("error");
        setDetailsError("Local server datastore path could not be resolved.");
      });
      return;
    }

    let active = true;
    startTransition(() => {
      setDetailsStatus("loading");
      setDetailsError(null);
    });

    void (async () => {
      try {
        if (localServer) {
          const nextDetails = await readLocalServerDetails(localServer.path);
          if (!active) {
            return;
          }

          startTransition(() => {
            setLiveRemoteServer(null);
            setServerDetails(nextDetails);
            setDetailsStatus("idle");
            setDetailsError(null);
          });
          return;
        }

        const nextRemoteServer = await getRemoteApiClient().readServerDetails(serverId);
        if (!active) {
          return;
        }

        startTransition(() => {
          setLiveRemoteServer(nextRemoteServer);
          setServerDetails(nextRemoteServer.details);
          setDetailsStatus("idle");
          setDetailsError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        const message =
          errorMessage(loadError, localServer ? "Failed to load local server details." : "Failed to load remote server details.");
        startTransition(() => {
          setLiveRemoteServer(null);
          setServerDetails(null);
          setDetailsStatus("error");
          setDetailsError(message);
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [liveRemoteEnabled, liveRemotePending, localServer, reloadToken, screenshotScenario, serverId]);

  useEffect(() => {
    if (!serverId) {
      return;
    }

    if (screenshotScenario) {
      startTransition(() => {
        setServerFiles(null);
        setServerFilesStatus("idle");
        setServerFilesError(null);
      });
      return;
    }

    if (!serverDetails?.directory) {
      startTransition(() => {
        setServerFiles(null);
        setServerFilesStatus("idle");
        setServerFilesError(null);
      });
      return;
    }

    const currentFileRootPath = serverDetails.directory;

    let active = true;
    startTransition(() => {
      setServerFilesStatus("loading");
      setServerFilesError(null);
    });

    void (async () => {
      try {
        const nextListing = isRemoteDetail
          ? await getRemoteApiClient().listServerFiles(serverId, serverFilesPath || undefined)
          : await readLocalServerFiles(currentFileRootPath, serverFilesPath || undefined);
        if (!active) {
          return;
        }

        startTransition(() => {
          setServerFiles(nextListing);
          setServerFilesStatus("idle");
          setServerFilesError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        startTransition(() => {
          setServerFiles(null);
          setServerFilesStatus("error");
          setServerFilesError(
            errorMessage(loadError, "Failed to load server files."),
          );
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [
    fileRootPath,
    isRemoteDetail,
    reloadToken,
    screenshotScenario,
    serverFilesPath,
    serverId,
  ]);

  useEffect(() => {
    if (!selectedRemoteFilePath || !serverId || !fileRootPath) {
      startTransition(() => {
        setSelectedRemoteFileContent(null);
        setSelectedRemoteFileDraft("");
        setSelectedRemoteFileStatus("idle");
        setSelectedRemoteFileError(null);
      });
      return;
    }

    if (screenshotScenario) {
      startTransition(() => {
        setSelectedRemoteFileContent(null);
        setSelectedRemoteFileDraft("");
        setSelectedRemoteFileStatus("idle");
        setSelectedRemoteFileError(null);
      });
      return;
    }

    let active = true;
    startTransition(() => {
      setSelectedRemoteFileStatus("loading");
      setSelectedRemoteFileError(null);
    });

    void (async () => {
      try {
        const nextContent = isRemoteDetail
          ? await getRemoteApiClient().readServerFileContent(serverId, selectedRemoteFilePath)
          : await readLocalServerFileContent(fileRootPath, selectedRemoteFilePath);
        if (!active) {
          return;
        }

        startTransition(() => {
          setSelectedRemoteFileContent(nextContent);
          setSelectedRemoteFileDraft(nextContent.content ?? "");
          setSelectedRemoteFileStatus("idle");
          setSelectedRemoteFileError(null);
        });
      } catch (loadError) {
        if (!active) {
          return;
        }

        startTransition(() => {
          setSelectedRemoteFileContent(null);
          setSelectedRemoteFileDraft("");
          setSelectedRemoteFileStatus("error");
          setSelectedRemoteFileError(
            errorMessage(loadError, "Failed to load remote file content."),
          );
        });
      }
    })();

    return () => {
      active = false;
    };
  }, [fileRootPath, isRemoteDetail, reloadToken, screenshotScenario, selectedRemoteFilePath, serverId]);

  async function handleConsoleConnect() {
    if (!serverId || isRemoteDetail) {
      return;
    }

    const consoleLaunchPreview = screenshotScenario?.consoleLaunchResult;

    if (consoleLaunchPreview) {
      startTransition(() => {
        setConsoleSession(consoleLaunchPreview);
        setConsoleConnected(true);
        setConsoleOutput(screenshotScenario?.commandResults?.logs?.stdout ?? "");
        setConsoleMessage(`Console attached in the desktop client: ${consoleLaunchPreview.commandPreview}`);
        setConsoleError(null);
        setConsoleStatus("idle");
      });
      return;
    }

    if (screenshotScenario) return;
    startTransition(() => {
      setConsoleStatus("launching");
      setConsoleError(null);
      setConsoleMessage(null);
    });

    stopConsoleListening();
    consoleSessionIdRef.current = null;
    consoleTranscriptRef.current = "";
    try {
      // Listen first: the bridge holds early output and the exit until markLocalServerConsoleReady.
      const bridged = isTauriRuntime();
      const unlisten = bridged ? await listenForConsoleEvents(serverId) : () => undefined;
      consoleUnlistenRef.current = unlisten;
      let launchResult: LocalConsoleLaunchResult;
      try {
        launchResult = await connectLocalServerConsole(serverId);
      } catch (connectError) {
        stopConsoleListening();
        throw connectError;
      }
      if (!pageMountedRef.current || consoleUnlistenRef.current !== unlisten) {
        // The page closed or another connect started while this one was launching.
        unlisten();
        if (consoleUnlistenRef.current === unlisten) consoleUnlistenRef.current = null;
        void closeLocalServerConsoleSession(launchResult.sessionId).catch(() => undefined);
        return;
      }
      consoleSessionIdRef.current = launchResult.sessionId;
      startTransition(() => {
        setConsoleStatus("idle");
        setConsoleSession(launchResult);
        setConsoleConnected(true);
        setConsoleOutput("");
        setConsoleInput("");
        setConsoleError(null);
        setConsoleMessage(
          `Console attached in the desktop client: ${launchResult.commandPreview}`,
        );
      });
      if (bridged) await markLocalServerConsoleReady(launchResult.sessionId);
    } catch (launchError) {
      const failedSessionId = consoleSessionIdRef.current;
      consoleSessionIdRef.current = null;
      stopConsoleListening();
      if (failedSessionId) void closeLocalServerConsoleSession(failedSessionId).catch(() => undefined);
      const message =
        errorMessage(launchError, "Failed to connect to the server console.");
      startTransition(() => {
        setConsoleStatus("idle");
        setConsoleConnected(false);
        setConsoleError(message);
      });
    }
  }

  function disconnectConsoleSession() {
    startTransition(() => {
      setConsoleConnected(false);
      setConsoleMessage("Disconnected in-client console session.");
      setConsoleError(null);
      setConsoleInput("");
      setConsoleInputStatus("idle");
    });
  }

  async function handleConsoleInputSend() {
    if (!consoleSession || consoleInput.trim().length === 0) {
      return;
    }

    startTransition(() => {
      setConsoleInputStatus("sending");
      setConsoleError(null);
    });

    try {
      if (!screenshotScenario && isTauriRuntime()) {
        await sendLocalServerConsoleInput(consoleSession.sessionId, consoleInput.trim());
      }

      const sentInput = consoleInput.trim();
      startTransition(() => {
        setConsoleInputStatus("idle");
        setConsoleInput("");
        setConsoleMessage(`Sent console input through AlphaGSM: ${sentInput}`);
      });

      if (screenshotScenario) {
        startTransition(() => {
          setConsoleOutput((current) => appendConsoleOutput(current, `\n> ${sentInput}\n`));
        });
      }
    } catch (sendError) {
      startTransition(() => {
        setConsoleInputStatus("idle");
        setConsoleError(
          errorMessage(sendError, "Failed to send console input through AlphaGSM."),
        );
      });
    }
  }

  function stopConsoleListening() {
    const unlisten = consoleUnlistenRef.current;
    consoleUnlistenRef.current = null;
    unlisten?.();
  }

  /** Registers both console listeners; events for any other session are ignored. */
  async function listenForConsoleEvents(targetServerId: string): Promise<() => void> {
    const unlistenOutput = await listen<LocalConsoleOutputEvent>(CONSOLE_OUTPUT_EVENT, (event) => {
      if (event.payload.sessionId !== consoleSessionIdRef.current) {
        return;
      }

      const { chunk } = event.payload;
      consoleTranscriptRef.current = appendConsoleOutput(consoleTranscriptRef.current, chunk);
      startTransition(() => {
        setConsoleOutput((current) => appendConsoleOutput(current, chunk));
      });
    });

    let unlistenExit: () => void;
    try {
      unlistenExit = await listen<LocalConsoleExitEvent>(CONSOLE_EXIT_EVENT, (event) => {
        if (event.payload.sessionId !== consoleSessionIdRef.current) {
          return;
        }

        const ended = describeConsoleExit(consoleTranscriptRef.current, event.payload.exitCode, targetServerId);
        consoleSessionIdRef.current = null;
        stopConsoleListening();
        startTransition(() => {
          setConsoleConnected(false);
          setConsoleMessage(ended.failed ? null : ended.message);
          setConsoleError(ended.failed ? ended.message : null);
        });
      });
    } catch (listenError) {
      unlistenOutput();
      throw listenError;
    }

    return () => {
      unlistenOutput();
      unlistenExit();
    };
  }

  useEffect(() => {
    pageMountedRef.current = true;
    return () => {
      pageMountedRef.current = false;
      stopConsoleListening();
    };
  }, []);

  useEffect(() => {
    if (!consoleSession || !consoleConnected || screenshotScenario || !isTauriRuntime()) {
      return;
    }

    const sessionId = consoleSession.sessionId;
    return () => {
      if (consoleSessionIdRef.current === sessionId) {
        consoleSessionIdRef.current = null;
        stopConsoleListening();
      }
      void closeLocalServerConsoleSession(sessionId).catch(() => undefined);
    };
  }, [consoleConnected, consoleSession, screenshotScenario]);

  async function handleServerCommand(command: MirroredServerCommandName) {
    if (!serverId) {
      return;
    }

    if (screenshotScenario?.commandResults?.[command]) {
      startTransition(() => {
        setCommandStatus("idle");
        setCommandError(null);
        setCommandResult(screenshotScenario.commandResults?.[command] ?? null);
      });
      return;
    }

    if (screenshotScenario) return;
    if (!isRemoteDetail && isTauriRuntime() && JOB_SERVER_COMMANDS.has(command)) {
      startTransition(() => {
        setCommandError(null);
        setCommandResult(null);
      });
      // The job's own panel shows its progress, output and failure reason.
      await startServerJob(serverId, command, visualServerName ?? serverId);
      return;
    }
    startTransition(() => {
      setCommandStatus("running");
      setCommandError(null);
    });

    try {
      const nextResult = isRemoteDetail
        ? await getRemoteApiClient().runServerCommand(serverId, command, {
            input: command === "send" ? sendInput : undefined,
            lines: command === "logs" ? 50 : undefined,
          })
        : await runLocalServerCommand(serverId, command, {
            input: command === "send" ? sendInput : undefined,
            lines: command === "logs" ? 50 : undefined,
          });
      startTransition(() => {
        setCommandStatus("idle");
        setCommandError(
          nextResult.success
            ? null
            : commandFailureHeadline(nextResult, command, serverId),
        );
        setCommandResult(nextResult);
        if (["start", "stop", "restart", "status"].includes(command) && !isRemoteDetail) void checkServerConnection();
        if (command === "send") {
          setSendInput("");
        }
      });
    } catch (runError) {
      const message =
        errorMessage(runError, `Failed to run AlphaGSM ${command}.`);
      startTransition(() => {
        setCommandStatus("idle");
        setCommandError(message);
      });
    }
  }

  async function handleSaveSetting(setting: LocalServerSetting) {
    if (!serverId) {
      return;
    }

    const nextValue = settingsDrafts[setting.canonicalKey] ?? "";

    startTransition(() => {
      setSavingSettingKey(setting.canonicalKey);
      setSettingsError(null);
      setSettingsMessage(null);
    });

    try {
      const updated = isRemoteDetail
        ? await getRemoteApiClient().updateServerSetting(
            serverId,
            setting.canonicalKey,
            nextValue,
          )
        : await writeLocalServerSetting(
            serverId,
            setting.canonicalKey,
            nextValue,
          );
      startTransition(() => {
        setServerSettings((current) =>
          current.map((entry) =>
            entry.canonicalKey === updated.canonicalKey
              ? {
                  ...entry,
                  hasValue: true,
                  currentValue: updated.currentValue,
                  displayValue: updated.displayValue,
                }
              : entry,
          ),
        );
        setSettingsDrafts((current) => ({
          ...current,
          [updated.canonicalKey]: updated.displayValue,
        }));
        setSavingSettingKey(null);
        setSettingsMessage(`Saved ${updated.canonicalKey}.`);
      });
    } catch (saveError) {
      startTransition(() => {
        setSavingSettingKey(null);
        setSettingsError(
          errorMessage(saveError, `Failed to save ${setting.canonicalKey}.`),
        );
      });
    }
  }

  async function executeModuleCommand(commandName: string, args: string[]) {
    if (!serverId) {
      return false;
    }

    startTransition(() => {
      setRunningModuleCommand(commandName);
      setModuleCommandError(null);
      setModMessage(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().runServerModuleCommand(serverId, commandName, args)
        : await runLocalServerModuleCommand(serverId, commandName, args);
      let refreshedModState: LocalServerModState | null = null;
      if (!screenshotScenario && commandName === "mod" && result.success) {
        try {
          refreshedModState = isRemoteDetail
            ? await getRemoteApiClient().readServerModState(serverId)
            : await readLocalServerModState(serverId);
        } catch {
          refreshedModState = null;
        }
      }

      startTransition(() => {
        setRunningModuleCommand(null);
        setModuleCommandResult(result);
        setModuleCommandError(
          result.success ? null : commandFailureHeadline(result, commandName, serverId),
        );
        if (refreshedModState) {
          setModState(refreshedModState);
        }
      });
      return result.success;
    } catch (runError) {
      startTransition(() => {
        setRunningModuleCommand(null);
        setModuleCommandError(
          errorMessage(runError, `Failed to run module command ${commandName}.`),
        );
      });
      return false;
    }
  }

  async function handleRemoteDirectoryCreate() {
    if (!serverId || !fileRootPath) {
      return;
    }

    const name = newRemoteDirectoryName.trim();
    if (!name) {
      setRemoteFileActionError("Directory name is required.");
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().createServerDirectory(serverId, serverFilesPath || null, name)
        : await createLocalServerDirectory(fileRootPath, serverFilesPath || null, name);
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setNewRemoteDirectoryName("");
        setReloadToken((current) => current + 1);
      });
    } catch (createError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(createError, "Failed to create remote directory."),
        );
      });
    }
  }

  async function handleRemoteFileCreate() {
    if (!serverId || !fileRootPath) {
      return;
    }

    const path = buildRelativeFilePath(serverFilesPath, newRemoteFileName);
    if (!path) {
      setRemoteFileActionError("File name is required.");
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().createServerFile(serverId, path, newRemoteFileDraft)
        : await createLocalServerFile(fileRootPath, path, newRemoteFileDraft);
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setNewRemoteFileName("");
        setNewRemoteFileDraft("");
        setSelectedRemoteFilePath(result.path);
        setReloadToken((current) => current + 1);
      });
    } catch (createError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(createError, "Failed to create remote file."),
        );
      });
    }
  }

  async function handleRemoteFileSave() {
    if (!serverId || !selectedRemoteFilePath || !fileRootPath) {
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().updateServerFile(
            serverId,
            selectedRemoteFilePath,
            selectedRemoteFileDraft,
          )
        : await updateLocalServerFile(
            fileRootPath,
            selectedRemoteFilePath,
            selectedRemoteFileDraft,
          );
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setReloadToken((current) => current + 1);
      });
    } catch (saveError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(saveError, "Failed to save remote file."),
        );
      });
    }
  }

  async function handleRemoteFileUpload(fileList: FileList | null) {
    const file = fileList?.[0];
    if (!file || !serverId || !fileRootPath) {
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().uploadServerFile(serverId, serverFilesPath || null, file)
        : await uploadLocalServerFile(
            fileRootPath,
            serverFilesPath || null,
            file.name,
            await readTextUploadFile(file),
          );
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setReloadToken((current) => current + 1);
      });
    } catch (uploadError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(uploadError, "Failed to upload remote file."),
        );
      });
    }
  }

  async function handleRemotePathDelete(path: string) {
    if (!serverId || !fileRootPath) {
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().deleteServerPath(serverId, path)
        : await deleteLocalServerPath(fileRootPath, path);
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setReloadToken((current) => current + 1);
        if (selectedRemoteFilePath === path || selectedRemoteFilePath?.startsWith(`${path}/`)) {
          setSelectedRemoteFilePath(null);
          setSelectedRemoteFileContent(null);
          setSelectedRemoteFileDraft("");
          setSelectedRemoteFileStatus("idle");
          setSelectedRemoteFileError(null);
        }
      });
    } catch (deleteError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(deleteError, "Failed to delete remote path."),
        );
      });
    }
  }

  function queueMovePath(path: string) {
    setMoveSourcePath(path);
    setMoveDestinationPath(path);
  }

  function queueArchivePath(path: string) {
    setArchiveSourcePath(path);
    setArchiveDestinationPath(buildArchiveDestinationPath(path));
  }

  function queueExtractPath(path: string) {
    setExtractArchivePath(path);
    setExtractDestinationPath(buildExtractDestinationPath(path));
  }

  async function handleMovePath() {
    if (!serverId || !fileRootPath) {
      return;
    }

    const sourcePath = moveSourcePath.trim();
    const destinationPath = moveDestinationPath.trim();
    if (!sourcePath || !destinationPath) {
      setRemoteFileActionError("Current and destination paths are required.");
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().moveServerPath(serverId, sourcePath, destinationPath)
        : await moveLocalServerPath(fileRootPath, sourcePath, destinationPath);
      const nextSelectedPath = selectedRemoteFilePath
        ? replacePathPrefix(selectedRemoteFilePath, sourcePath, destinationPath)
        : null;
      const nextListingPath = replacePathPrefix(serverFilesPath, sourcePath, destinationPath);

      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setMoveSourcePath(result.path);
        setMoveDestinationPath(result.path);
        setServerFilesPath(nextListingPath);
        setReloadToken((current) => current + 1);
        if (nextSelectedPath !== selectedRemoteFilePath) {
          setSelectedRemoteFilePath(nextSelectedPath);
          setSelectedRemoteFileContent(null);
          setSelectedRemoteFileDraft("");
          setSelectedRemoteFileStatus(nextSelectedPath ? "loading" : "idle");
          setSelectedRemoteFileError(null);
        }
      });
    } catch (moveError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(moveError, "Failed to move server path."),
        );
      });
    }
  }

  async function handleArchivePath() {
    if (!serverId || !fileRootPath) {
      return;
    }

    const sourcePath = archiveSourcePath.trim();
    const destinationPath = archiveDestinationPath.trim();
    if (!sourcePath || !destinationPath) {
      setRemoteFileActionError("Archive source and destination paths are required.");
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().archiveServerPath(serverId, sourcePath, destinationPath)
        : await archiveLocalServerPath(fileRootPath, sourcePath, destinationPath);
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setArchiveSourcePath(sourcePath);
        setArchiveDestinationPath(result.path);
        setReloadToken((current) => current + 1);
      });
    } catch (archiveError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(archiveError, "Failed to archive server path."),
        );
      });
    }
  }

  async function handleExtractArchive() {
    if (!serverId || !fileRootPath) {
      return;
    }

    const archivePath = extractArchivePath.trim();
    const destinationPath = extractDestinationPath.trim();
    if (!archivePath) {
      setRemoteFileActionError("Archive path is required.");
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().extractServerArchive(
            serverId,
            archivePath,
            destinationPath || null,
          )
        : await extractLocalServerArchive(fileRootPath, archivePath, destinationPath || null);
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(result.message);
        setServerFilesPath(destinationPath);
        setReloadToken((current) => current + 1);
      });
    } catch (extractError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(extractError, "Failed to extract archive."),
        );
      });
    }
  }

  async function handleFileDownload(path: string) {
    if (!serverId || !fileRootPath) {
      return;
    }

    startTransition(() => {
      setRemoteFileActionStatus("working");
      setRemoteFileActionMessage(null);
      setRemoteFileActionError(null);
    });

    try {
      const content = isRemoteDetail
        ? await getRemoteApiClient().readServerFileContent(serverId, path)
        : await readLocalServerFileContent(fileRootPath, path);
      if (!content.editable || content.content === null) {
        throw new Error("Only text file downloads are supported by the current file manager.");
      }

      triggerTextDownload(content.name, content.content);

      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionMessage(`Downloaded file ${path}.`);
      });
    } catch (downloadError) {
      startTransition(() => {
        setRemoteFileActionStatus("idle");
        setRemoteFileActionError(
          errorMessage(downloadError, "Failed to download file."),
        );
      });
    }
  }

  async function handleCreateSchedule() {
    if (!serverId) {
      return;
    }

    startTransition(() => {
      setScheduleMutationStatus("working");
      setScheduleMessage(null);
      setSchedulesError(null);
    });

    try {
      await (isRemoteDetail
        ? getRemoteApiClient().createServerSchedule(
            serverId,
            scheduleName,
            scheduleAction,
            scheduleCadence,
            scheduleAction === "command" ? scheduleCommand : null,
          )
        : createLocalServerSchedule(
            serverId,
            scheduleName,
            scheduleAction,
            scheduleCadence,
            scheduleAction === "command" ? scheduleCommand : null,
          ));

      startTransition(() => {
        setScheduleMutationStatus("idle");
        setScheduleMessage(`Created schedule ${scheduleName.trim()}.`);
        setScheduleName("");
        setScheduleAction("restart");
        setScheduleCadence("");
        setScheduleCommand("");
        setReloadToken((current) => current + 1);
      });
    } catch (scheduleError) {
      startTransition(() => {
        setScheduleMutationStatus("idle");
        setSchedulesError(
          errorMessage(scheduleError, "Failed to create schedule."),
        );
      });
    }
  }

  async function handleToggleSchedule(schedule: LocalServerScheduleRecord) {
    if (!serverId) {
      return;
    }

    startTransition(() => {
      setScheduleMutationStatus("working");
      setScheduleMessage(null);
      setSchedulesError(null);
    });

    try {
      await (isRemoteDetail
        ? getRemoteApiClient().setServerScheduleEnabled(serverId, schedule.id, !schedule.enabled)
        : setLocalServerScheduleEnabled(serverId, schedule.id, !schedule.enabled));
      startTransition(() => {
        setScheduleMutationStatus("idle");
        setScheduleMessage(`${!schedule.enabled ? "Enabled" : "Disabled"} schedule ${schedule.name}.`);
        setReloadToken((current) => current + 1);
      });
    } catch (scheduleError) {
      startTransition(() => {
        setScheduleMutationStatus("idle");
        setSchedulesError(
          errorMessage(scheduleError, "Failed to update schedule."),
        );
      });
    }
  }

  async function handleDeleteSchedule(schedule: LocalServerScheduleRecord) {
    if (!serverId) {
      return;
    }

    startTransition(() => {
      setScheduleMutationStatus("working");
      setScheduleMessage(null);
      setSchedulesError(null);
    });

    try {
      const result = isRemoteDetail
        ? await getRemoteApiClient().deleteServerSchedule(serverId, schedule.id)
        : await deleteLocalServerSchedule(serverId, schedule.id);
      startTransition(() => {
        setScheduleMutationStatus("idle");
        setScheduleMessage(result.message);
        setReloadToken((current) => current + 1);
      });
    } catch (scheduleError) {
      startTransition(() => {
        setScheduleMutationStatus("idle");
        setSchedulesError(
          errorMessage(scheduleError, "Failed to delete schedule."),
        );
      });
    }
  }

  async function handleRunModuleCommand(command: LocalServerModuleCommand) {
    const args = (moduleCommandDrafts[command.name] ?? [])
      .map((value) => value.trim())
      .filter((value, index) => {
        if (index < command.requiredArguments.length) {
          return true;
        }
        return value.length > 0;
      });

    if (args.length < command.requiredArguments.length) {
      setModuleCommandError(`Command ${command.name} requires more arguments.`);
      return;
    }

    await executeModuleCommand(command.name, args);
  }

  async function handleRunModAction(action: (typeof MOD_ACTIONS)[number]["value"]) {
    await executeModuleCommand("mod", [action]);
  }

  function handleEditDesiredMod(entry: ModDesiredEntry) {
    startTransition(() => {
      setEditingDesiredMod(entry);
      setModAddSource(entry.source);
      setModIdentifier(entry.requestedId);
      setModExtra(entry.extra ?? "");
      setModMessage(null);
      setModuleCommandError(null);
    });
  }

  function handleCancelDesiredModEdit() {
    startTransition(() => {
      setEditingDesiredMod(null);
      setModIdentifier("");
      setModExtra("");
      setModMessage(null);
      setModuleCommandError(null);
    });
  }

  async function handleRemoveDesiredMod(entry: ModDesiredEntry) {
    if (!serverId) {
      return;
    }

    const mutationKey = getDesiredModKey(entry.source, entry.index);
    startTransition(() => {
      setMutatingDesiredMod(mutationKey);
      setModuleCommandError(null);
      setModMessage(null);
    });

    try {
      const nextState = isRemoteDetail
        ? await getRemoteApiClient().removeServerDesiredMod(serverId, entry.source, entry.index)
        : await removeLocalServerDesiredMod(serverId, entry.source, entry.index);
      startTransition(() => {
        setModState(nextState);
        setMutatingDesiredMod(null);
        setModMessage(`Removed ${entry.requestedId}.`);
        if (
          editingDesiredMod &&
          editingDesiredMod.source === entry.source &&
          editingDesiredMod.index === entry.index
        ) {
          setEditingDesiredMod(null);
          setModIdentifier("");
          setModExtra("");
        }
      });
    } catch (removeError) {
      startTransition(() => {
        setMutatingDesiredMod(null);
        setModuleCommandError(
          errorMessage(removeError, `Failed to remove ${entry.requestedId}.`),
        );
      });
    }
  }

  async function handleAddModSource() {
    const trimmedIdentifier = modIdentifier.trim();
    const trimmedExtra = modExtra.trim();

    if (!trimmedIdentifier) {
      setModuleCommandError(`Mod add requires ${getModIdentifierLabel(modAddSource).toLowerCase()}.`);
      return;
    }

    const args = buildModCommandArgs(modAddSource, trimmedIdentifier, trimmedExtra);

    if (!editingDesiredMod) {
      const added = await executeModuleCommand("mod", args);
      if (added) {
        startTransition(() => {
          setModIdentifier("");
          setModExtra("");
          setModMessage(`Added ${trimmedIdentifier}.`);
        });
      }
      return;
    }

    if (!serverId) {
      return;
    }

    const originalEntry = editingDesiredMod;
    const mutationKey = getDesiredModKey(originalEntry.source, originalEntry.index);

    startTransition(() => {
      setMutatingDesiredMod(mutationKey);
      setModuleCommandError(null);
      setModMessage(null);
    });

    try {
      const nextState = isRemoteDetail
        ? await getRemoteApiClient().removeServerDesiredMod(
            serverId,
            originalEntry.source,
            originalEntry.index,
          )
        : await removeLocalServerDesiredMod(
            serverId,
            originalEntry.source,
            originalEntry.index,
          );
      startTransition(() => {
        setModState(nextState);
      });
    } catch (removeError) {
      startTransition(() => {
        setMutatingDesiredMod(null);
        setModuleCommandError(
          errorMessage(removeError, `Failed to update ${originalEntry.requestedId}.`),
        );
      });
      return;
    }

    const updated = await executeModuleCommand("mod", args);
    if (updated) {
      startTransition(() => {
        setEditingDesiredMod(null);
        setMutatingDesiredMod(null);
        setModIdentifier("");
        setModExtra("");
        setModMessage(`Updated ${trimmedIdentifier}.`);
      });
      return;
    }

    const rollbackArgs = buildModCommandArgs(
      originalEntry.source,
      originalEntry.requestedId,
      originalEntry.extra ?? "",
    );
    const restored = await executeModuleCommand("mod", rollbackArgs);
    startTransition(() => {
      setMutatingDesiredMod(null);
      if (restored) {
        setModuleCommandError(
          `Failed to update ${originalEntry.requestedId}. Original entry was restored.`,
        );
      } else {
        setModuleCommandError(
          `Failed to update ${originalEntry.requestedId}, and restoring the original entry also failed.`,
        );
      }
    });
  }

  const consoleAvailable = !isRemoteDetail && (serverDetails?.consoleSupported ?? false)
    && Boolean(environment?.alphagsmInstalled) && (!screenshotScenario || Boolean(screenshotScenario.consoleLaunchResult));
  const mirroredCommandsAvailable = isRemoteDetail
    ? Boolean(serverId) && Boolean(remoteViewerPermissions?.canRunCommands)
    : Boolean(serverId) && Boolean(environment?.alphagsmInstalled);
  const settingsAvailable = screenshotScenario ? false : isRemoteDetail
    ? Boolean(serverId) && Boolean(remoteViewerPermissions?.canEditSettings)
    : Boolean(serverId) && Boolean(environment?.alphagsmInstalled);
  const modControlsAvailable = screenshotScenario ? false : isRemoteDetail
    ? Boolean(serverId) && Boolean(remoteViewerPermissions?.canManageMods)
    : Boolean(serverId) && Boolean(environment?.alphagsmInstalled);
  const secretSettings = serverSettings.filter((setting) => setting.secret);
  const visibleSettings = serverSettings.filter((setting) => !setting.secret);
  const availableModSources = getAvailableModSources(modState);
  const desiredModEntries = getDesiredModEntries(modState);
  const installedModEntries = getInstalledModEntries(modState);
  const genericModuleCommands = moduleCommands.filter((command) => command.name !== "mod");
  const modCommand = moduleCommands.find((command) => command.name === "mod") ?? null;

  const consoleButtonLabel =
    consoleStatus === "launching"
      ? "Connecting Console..."
      : consoleConnected
        ? "Console Connected"
        : "Connect to Console";
  const displayNames = useServerDisplayNames();
  const localDisplayName = localServer ? displayNames[serverIdentity({ transport: "local" }, localServer.id)] ?? localServer.id : null;
  const visualServerName = isRemoteDetail
    ? activeRemoteServer?.name ?? serverId
    : localDisplayName ?? serverId;
  const visualServerId = isRemoteDetail
    ? activeRemoteServer?.id ?? serverId ?? "unknown"
    : localServer?.id ?? serverId ?? "unknown";
  const visualBase = resolveServerVisualSummary({ id: visualServerId, name: visualServerName ?? undefined, moduleId: serverDetails?.module ?? null });
  const gameArtwork = useGameArtwork(visualBase.module);
  const visualSummary = { ...visualBase, artwork: gameArtwork };
  const hasPhoto = Boolean(visualSummary.artwork.src);
  const bannerKey = serverIdentity({ transport: isRemoteDetail ? "controller" : "local" }, visualServerId);
  const bannerOverride = bannerOverrides[bannerKey] ?? bannerOverrides[visualServerId] ?? { kind: "preset", style: "default" };
  const detailOverrideStyle = bannerOverride.kind === "preset" ? bannerOverride.style : "default";
  const detailCustomBannerSrc = bannerOverride.kind === "custom" ? bannerOverride.imageDataUrl : null;
  const canRenderServer = Boolean(server && (environment || isRemoteDetail));
  const detailGradientClass =
    detailCustomBannerSrc || detailOverrideStyle === "default"
      ? null
      : `fleet-card-media-gradient fleet-card-media-gradient-${detailOverrideStyle}`;
  const missingRemoteControls: string[] = [];
  if (isRemoteDetail && !canViewActivity) {
    missingRemoteControls.push("activity history");
  }
  if (isRemoteDetail && !canManageSchedules) {
    missingRemoteControls.push("automation controls");
  }
  const remotePolicyReviewHref = `/session${scenarioSearch}`;

  function handlePageRefresh() {
    if (isRemoteDetail) {
      startTransition(() => {
        setReloadToken((current) => current + 1);
      });
      return;
    }

    void refresh().finally(() => {
      startTransition(() => {
        setReloadToken((current) => current + 1);
      });
    });
  }

  function clearCustomBannerOverride() {
    if (!visualServerId || isRemoteDetail || bannerOverride.kind !== "custom") {
      return;
    }

    updateServerBannerOverride(bannerKey, { kind: "preset", style: "default" });
    startTransition(() => {
      setBannerMessage(`Restored preset banner art for ${visualServerName ?? visualServerId}.`);
    });
  }

  return (
    <section className="panel page-stack">
      <div className="page-header">
        <div>
          <p className="eyebrow">Servers</p>
          <h2>
            {isRemoteDetail
              ? activeRemoteServer?.name ?? (detailsStatus === "error" ? "Server unavailable" : serverId)
              : localDisplayName ?? "Server not found"}
          </h2>
          <p className="panel-copy">
            {isRemoteScenario
              ? "Controller-managed server · Preview"
              : isLiveRemoteDetail
                ? [remoteNodePlacement, "Remote controller"].filter(Boolean).join(" · ")
                : "This machine · Local server"}
          </p>
        </div>

        <div className="button-row">
          <button className="action-button" onClick={() => handlePageRefresh()} type="button">
            {isRemoteDetail ? "Refresh remote detail" : "Refresh discovery"}
          </button>
          <Link className="action-button action-button-secondary" to={`/servers${scenarioSearch}`}>
            Back to fleet
          </Link>
        </div>
      </div>

      {!isRemoteDetail && !screenshotScenario && localServer && <ServerTelemetryPanel target={{ id: serverId, source: { transport: "local" } }} />}

      {status === "loading" && !isRemoteDetail ? (
        <div className="status-banner">Loading local server details...</div>
      ) : null}

      {status === "error" ? (
        <div className="status-banner status-banner-error" role="alert">
          {error}
        </div>
      ) : null}

      {detailsStatus === "loading" ? (
        <div className="status-banner">Loading server metadata...</div>
      ) : null}

      {detailsError ? (
        <div className="status-banner status-banner-error" role="alert">
          {detailsError}
        </div>
      ) : null}

      {consoleMessage ? <div className="status-banner status-banner-success">{consoleMessage}</div> : null}

      {consoleError ? (
        <div className="status-banner status-banner-error" role="alert">
          {consoleError}
        </div>
      ) : null}

      {commandError ? (
        <div className="status-banner status-banner-error" role="alert">
          {commandError}
        </div>
      ) : null}

      {settingsMessage ? <div className="status-banner status-banner-success">{settingsMessage}</div> : null}

      {settingsError ? (
        <div className="status-banner status-banner-error" role="alert">
          {settingsError}
        </div>
      ) : null}

      {moduleCommandError ? (
        <div className="status-banner status-banner-error" role="alert">
          {moduleCommandError}
        </div>
      ) : null}

      {modMessage ? <div className="status-banner status-banner-success">{modMessage}</div> : null}

      {modStateError ? (
        <div className="status-banner status-banner-error" role="alert">
          {modStateError}
        </div>
      ) : null}

      {bannerMessage ? <div className="status-banner status-banner-success">{bannerMessage}</div> : null}

      {canRenderServer ? (
        <>
          <section aria-labelledby="server-actions-heading" className="detail-card page-stack server-actions">
            <h3 id="server-actions-heading">Server actions</h3>
            <p className="panel-copy">
              {mirroredCommandsAvailable
                ? "Run common AlphaGSM commands directly from the server detail page."
                : isRemoteDetail
                  ? "Remote command execution is unavailable for this account on this server. Review controller-granted permissions in Session & Auth."
                  : "Mirrored commands require a local AlphaGSM install."}
            </p>

            <div className="action-grid" role="group" aria-label="Mirrored server commands">
              {SERVER_ACTIONS.map((action) => (
                action.command === "start" && localServer && !isRemoteDetail && !screenshotScenario ?
                <FirstStartWorld key={`first-start:${serverId}:${localServer.path}`} serverId={serverId}
                  serverName={visualServerName ?? undefined} disabled={!mirroredCommandsAvailable || actionBusy}
                  onStart={() => void handleServerCommand("start")} onStarted={() => void checkServerConnection()} /> :
                <button
                  className={action.command === "stop" || action.command === "restart"
                    ? "action-button action-button-warn"
                    : action.command === "start"
                      ? "action-button"
                      : "action-button action-button-secondary"}
                  disabled={!mirroredCommandsAvailable || actionBusy || Boolean(screenshotScenario && !screenshotScenario.commandResults?.[action.command])}
                  key={action.command}
                  onClick={() => void handleServerCommand(action.command)}
                  type="button"
                >
                  {action.label}
                </button>
              ))}
            </div>

            <div className="command-input-row">
              <label className="config-editor-label" htmlFor="console-send-input">
                Console input
              </label>
              <div className="command-input-actions">
                <input
                  className="command-input"
                  disabled={!mirroredCommandsAvailable || actionBusy}
                  id="console-send-input"
                  onChange={(event) => setSendInput(event.target.value)}
                  placeholder="status or say server maintenance in 5"
                  value={sendInput}
                />
                <button
                  className="action-button"
                  disabled={
                    !mirroredCommandsAvailable ||
                    commandStatus === "running" ||
                    sendInput.trim().length === 0
                  }
                  onClick={() => void handleServerCommand("send")}
                  type="button"
                >
                  Send Input
                </button>
              </div>
            </div>

            <article className="command-output-panel">
              <div className="command-output-header">
                <p className="eyebrow">Command Output</p>
                <span className="panel-copy">
                  {actionBusy
                    ? "Running..."
                    : actionJob && !commandResult
                      ? `${actionJob.command} (${actionJob.status})`
                    : commandResult
                      ? `${commandResult.command} (${commandResult.success ? "ok" : failedLabel(commandResult.exitCode)})`
                      : "No command run yet"}
                </span>
              </div>

              {actionJob && !commandResult ? (
                <JobTimeline jobs={[actionJob]} />
              ) : commandResult ? (
                <>
                  <p className="command-preview">{commandResult.commandPreview}</p>
                  <pre className="command-output-block">{commandResult.stdout || "(no stdout)"}</pre>
                  {commandResult.stderr ? (
                    <pre className="command-output-block command-output-error">
                      {commandResult.stderr}
                    </pre>
                  ) : null}
                </>
              ) : (
                <p className="panel-copy">
                  Choose a mirrored AlphaGSM command to inspect its output here.
                </p>
              )}
            </article>
          </section>

          <article className="detail-card page-stack">
            <div className="console-card-header">
              <div>
                <p className="eyebrow">Console</p>
                <p className="panel-copy">
                  {consoleAvailable
                    ? "Attach the live AlphaGSM console in the desktop client and stream the terminal session here."
                    : isRemoteDetail && remoteViewerPermissions?.canConnectConsole
                      ? "Use server commands for this controller instance. Interactive console is available on local and SSH machines."
                      : isRemoteDetail
                      ? "Remote console access is unavailable for this account on this server. Review controller-granted permissions in Session & Auth."
                      : "Console connect requires a local AlphaGSM install and datastore metadata."}
                </p>
              </div>
              <div className="button-row">
                <button
                  className="action-button"
                  disabled={!consoleAvailable || consoleStatus === "launching" || consoleConnected}
                  onClick={() => void handleConsoleConnect()}
                  type="button"
                >
                  {consoleButtonLabel}
                </button>
                {consoleConnected ? (
                  <button
                    className="action-button action-button-secondary"
                    onClick={() => disconnectConsoleSession()}
                    type="button"
                  >
                    Disconnect
                  </button>
                ) : null}
              </div>
            </div>
            {serverDetails ? (
              <dl className="detail-list">
                <div>
                  <dt>Console capable</dt>
                  <dd>{serverDetails.consoleSupported ? "Yes" : "No"}</dd>
                </div>
                <div>
                  <dt>Primary port</dt>
                  <dd>{serverDetails.primaryPort ?? "Unknown"}</dd>
                </div>
                <div>
                  <dt>Query port</dt>
                  <dd>{serverDetails.queryPort ?? "Unknown"}</dd>
                </div>
              </dl>
            ) : null}
            {consoleSession ? (
              <>
                <div className="command-input-row">
                  <label className="config-editor-label" htmlFor="live-console-input">
                    Session input
                  </label>
                  <div className="command-input-actions">
                    <input
                      className="command-input"
                      disabled={!consoleConnected || consoleInputStatus === "sending"}
                      id="live-console-input"
                      onChange={(event) => setConsoleInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void handleConsoleInputSend();
                        }
                      }}
                      placeholder="status or say server maintenance in 5"
                      value={consoleInput}
                    />
                    <button
                      className="action-button"
                      disabled={
                        !consoleConnected ||
                        consoleInputStatus === "sending" ||
                        consoleInput.trim().length === 0
                      }
                      onClick={() => void handleConsoleInputSend()}
                      type="button"
                    >
                      {consoleInputStatus === "sending" ? "Sending..." : "Send to Console"}
                    </button>
                  </div>
                </div>

                <div className="console-size-row">
                  <div className="console-size-presets">
                    <p className="eyebrow">Size Presets</p>
                    <div className="console-preset-buttons">
                      {CONSOLE_SIZE_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          className={`action-button action-button-secondary${consoleViewportHeight === preset.height ? " action-button-active" : ""}`}
                          onClick={() => {
                            setConsoleViewportHeight(preset.height);
                            setConsoleViewportWidth(preset.width);
                          }}
                          type="button"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="console-size-controls">
                    <p className="panel-copy">
                      Drag the lower-right corner to resize. Size is saved per server.
                    </p>
                    <button
                      className="action-button action-button-secondary"
                      disabled={
                        consoleViewportHeight === DEFAULT_CONSOLE_VIEWPORT_HEIGHT &&
                        consoleViewportWidth === DEFAULT_CONSOLE_VIEWPORT_WIDTH
                      }
                      onClick={() => {
                        setConsoleViewportHeight(DEFAULT_CONSOLE_VIEWPORT_HEIGHT);
                        setConsoleViewportWidth(DEFAULT_CONSOLE_VIEWPORT_WIDTH);
                      }}
                      type="button"
                    >
                      Reset Size
                    </button>
                  </div>
                </div>

                <article className="command-output-panel">
                  <div className="command-output-header">
                    <p className="eyebrow">Live Console Session</p>
                    <span className="panel-copy">
                      {consoleConnected ? "Streaming live session" : "Disconnected"}
                    </span>
                  </div>

                  <p className="command-preview">{consoleSession.commandPreview}</p>

                  {consoleOutput ? (
                    <pre
                      aria-label="Live console session output"
                      className="command-output-block command-output-block-live"
                      ref={consoleViewportRef}
                      style={{
                        height: `${consoleViewportHeight}px`,
                        width: consoleViewportWidth > 0 ? `${consoleViewportWidth}px` : undefined,
                      }}
                    >
                      {consoleOutput}
                    </pre>
                  ) : (
                    <p className="panel-copy">
                      {consoleConnected
                        ? "Waiting for streamed terminal output..."
                        : "Connect to the console to start a streamed AlphaGSM session in the app."}
                    </p>
                  )}
                </article>
              </>
            ) : null}
          </article>

        </>
      ) : null}

      {localServer && !isRemoteDetail && !screenshotScenario && isTauriRuntime() &&
        <RegisteredServerDownload serverId={serverId} moduleId={serverDetails?.module} serverName={visualServerName ?? serverId} />}
      {localServer && !isRemoteDetail && !screenshotScenario ? <ServerJoinPanel
        report={connectionReport} moduleId={serverDetails?.module}
        startRequested={(commandResult?.command === "start" && commandResult.success)
          || (!commandResult && actionJob?.command === "start" && actionJob.status === "completed")}
        onCheck={checkServerConnection} checking={connectionChecking} error={connectionError}
        onLogs={() => void handleServerCommand("logs")}
      /> : null}
      {server ? (
        <section className={`module-hero server-detail-hero${detailGradientClass ? ` ${detailGradientClass}` : ""}`} aria-label={`${visualServerName ?? "Server"} visual header`}>
          {detailCustomBannerSrc || (detailOverrideStyle === "default" && hasPhoto) ? (
            <img
              alt={detailCustomBannerSrc ? `Custom banner for ${visualServerName ?? "server"}.` : visualSummary.artwork.alt}
              className="module-hero-image"
              src={detailCustomBannerSrc ?? visualSummary.artwork.src}
              style={{ objectPosition: visualSummary.artwork.objectPosition }}
            />
          ) : null}
          <div className="module-hero-overlay">
            <div className="module-brand-row">
              <span className={`module-brand-mark module-brand-mark-${visualSummary.artwork.markTheme}`}>
                {visualSummary.artwork.markText}
              </span>
              {visualSummary.artwork.logoSrc ? (
                <span className="module-logo-shell">
                  <img
                    alt=""
                    aria-hidden="true"
                    className={visualSummary.artwork.officialLogoLightBackground ? "module-official-logo module-official-logo-hero game-logo-light" : "module-official-logo module-official-logo-hero"}
                    src={visualSummary.artwork.logoSrc}
                  />
                </span>
              ) : (
                <span className="module-logo-shell">
                  <span className="module-logo-fallback">{gameArtwork.label === "Placeholder Visual" ? visualSummary.logoFallbackText : gameArtwork.label}</span>
                </span>
              )}
              <span className="module-brand-caption">Server Identity</span>
            </div>
            <p className="eyebrow">Server Detail</p>
            <h3>{visualServerName ?? "Server"}</h3>
            <p className="panel-copy">
              {serverDetails?.module ?? "Unknown module"} · {isRemoteDetail ? "Remote server" : "Local server"}
            </p>
            {bannerOverride.kind === "custom" && bannerOverride.fileName ? (
              <p className="panel-copy">Custom banner: {bannerOverride.fileName}</p>
            ) : null}
            {!isRemoteDetail && bannerOverride.kind === "custom" ? (
              <details className="server-banner-customization">
                <summary>Customize banner</summary>
                <div className="button-row">
                  <button
                    className="action-button action-button-secondary"
                    onClick={() => clearCustomBannerOverride()}
                    type="button"
                  >
                    Use Preset Art
                  </button>
                </div>
              </details>
            ) : null}
            <GamePictureControls id={visualSummary.module.id} title={visualSummary.artwork.label} />
          </div>
          <p className="module-hero-credit">
            {bannerOverride.kind === "custom" ? <>Custom banner override stored locally on this machine.<GameLogoCredit artwork={visualSummary.artwork} /></>
              : detailOverrideStyle !== "default" ? <>Gradient override active.<GameLogoCredit artwork={visualSummary.artwork} /></>
              : <GameArtworkCredit artwork={visualSummary.artwork} />}
          </p>
        </section>
      ) : null}

      {canRenderServer ? (
        <>
          <div className="detail-grid">
            <article className="detail-card">
              <p className="eyebrow">Identity</p>
              <dl className="detail-list">
                <div>
                  <dt>{isRemoteDetail ? "Server name" : "Server ID"}</dt>
                  <dd>{isRemoteDetail ? activeRemoteServer?.name : localServer?.id}</dd>
                </div>
                <div>
                  <dt>{isRemoteDetail ? "Server ID" : "Definition path"}</dt>
                  <dd>{isRemoteDetail ? activeRemoteServer?.id : serverDetails?.path ?? localServer?.path}</dd>
                </div>
                <div>
                  <dt>Location</dt>
                  <dd>{isRemoteDetail ? "Remote" : "Local"}</dd>
                </div>
                <div>
                  <dt>Module</dt>
                  <dd>{serverDetails?.module ?? "Unknown"}</dd>
                </div>
              </dl>
            </article>

            <article className="detail-card">
              <p className="eyebrow">{isRemoteDetail ? "Remote State" : "Runtime Context"}</p>
              <dl className="detail-list">
                <div>
                  <dt>Runtime backend</dt>
                  <dd>
                    {formatRuntimeLabel(
                      isRemoteDetail
                        ? activeRemoteServer?.runtimeBackend ?? "unknown"
                        : serverDetails?.runtimeBackend ?? environment?.runtimeBackend ?? "unknown",
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{isRemoteDetail ? "Status" : "Server data path"}</dt>
                  <dd>
                    {isRemoteDetail
                      ? activeRemoteServer?.status ?? "unknown"
                      : serverDetails?.directory ??
                        (environment?.serverDataPath || "Not detected")}
                  </dd>
                </div>
                <div>
                  <dt>{isRemoteDetail ? "Map" : "AlphaGSM root"}</dt>
                  <dd>
                    {isRemoteDetail
                      ? activeRemoteServer?.map ?? "Unknown"
                      : serverDetails?.image ?? environment?.alphagsmRoot ?? "Not found"}
                  </dd>
                </div>
                <div>
                  <dt>{isRemoteDetail ? "Network mode" : "Console stop mode"}</dt>
                  <dd>{serverDetails?.stopMode ?? serverDetails?.networkMode ?? "Unknown"}</dd>
                </div>
              </dl>
            </article>
          </div>

          {serverDetails ? (
            <div className="detail-grid">
              <article className="detail-card page-stack">
                <div>
                  <p className="eyebrow">Network</p>
                  <p className="panel-copy">
                    Review placement and allocation details without digging through generic runtime metadata.
                  </p>
                </div>
                <dl className="detail-list">
                  <div>
                    <dt>{isRemoteDetail ? "Node placement" : "Host surface"}</dt>
                    <dd>{isRemoteDetail ? remoteNodePlacement ?? "Unknown" : "Local host"}</dd>
                  </div>
                  <div>
                    <dt>Network mode</dt>
                    <dd>{serverDetails.networkMode ?? "Unknown"}</dd>
                  </div>
                  <div>
                    <dt>Primary port</dt>
                    <dd>{formatPortValue(serverDetails.primaryPort)}</dd>
                  </div>
                  <div>
                    <dt>Query port</dt>
                    <dd>{formatPortValue(serverDetails.queryPort)}</dd>
                  </div>
                </dl>

                {serverDetails.ports.length > 0 ? (
                  <div>
                    <p className="eyebrow">Allocations</p>
                    <ul className="issue-list server-meta-list">
                      {serverDetails.ports.map((port, index) => (
                        <li key={`${port.host}-${port.container}-${port.protocol}-${index}`}>
                          {port.protocol?.toUpperCase() ?? "PORT"} {port.host ?? "?"}
                          {port.container ? ` -> ${port.container}` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="panel-copy">No additional allocation metadata recorded.</p>
                )}
              </article>

              <article className="detail-card">
                <p className="eyebrow">Storage</p>
                <dl className="detail-list">
                  <div>
                    <dt>Executable</dt>
                    <dd>{serverDetails.executableName ?? "Unknown"}</dd>
                  </div>
                  <div>
                    <dt>Container</dt>
                    <dd>{serverDetails.containerName ?? "Not configured"}</dd>
                  </div>
                  <div>
                    <dt>Version</dt>
                    <dd>{serverDetails.version ?? "Unknown"}</dd>
                  </div>
                </dl>
              </article>
            </div>
          ) : null}

          {serverDetails ? (
            <div className="detail-grid">
              <article className="detail-card page-stack">
                <div>
                  <p className="eyebrow">Backup Profiles</p>
                  <p className="panel-copy">
                    Review the AlphaGSM backup scope recorded for this server.
                  </p>
                </div>
                {serverDetails.backupProfiles.length > 0 ? (
                  <div className="settings-grid" role="list" aria-label="Backup profiles">
                    {serverDetails.backupProfiles.map((profile) => (
                      <article className="setting-card" key={profile.name} role="listitem">
                        <div className="server-card-header">
                          <div>
                            <h3>{profile.name}</h3>
                            <p className="server-subtitle">
                              {profile.targets.length > 0
                                ? `${profile.targets.length} target${profile.targets.length === 1 ? "" : "s"}`
                                : "Targets resolved by the module"}
                            </p>
                          </div>
                          <span className="pill">
                            {profile.replaceTargets ? "Overrides base" : "Extends base"}
                          </span>
                        </div>
                        {profile.base ? <p className="panel-copy">Base profile: {profile.base}</p> : null}
                        {profile.targets.length > 0 ? (
                          <ul className="issue-list server-meta-list">
                            {profile.targets.map((target) => (
                              <li key={`${profile.name}-${target}`}>{target}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="panel-copy">
                            This profile defers to module-defined backup targets.
                          </p>
                        )}
                      </article>
                    ))}
                  </div>
                ) : serverDetails.backupFiles.length > 0 ? (
                  <ul className="issue-list server-meta-list">
                    {serverDetails.backupFiles.map((entry) => (
                      <li key={entry}>{entry}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="panel-copy">No backup profile metadata recorded for this server.</p>
                )}
              </article>

              <article className="detail-card page-stack">
                <div>
                  <p className="eyebrow">Retention Schedule</p>
                  <p className="panel-copy">
                    Surface the backup retention policy from AlphaGSM server metadata.
                  </p>
                </div>
                {serverDetails.backupSchedule.length > 0 ? (
                  <dl className="detail-list">
                    {serverDetails.backupSchedule.map((entry, index) => (
                      <div key={`${entry.profile}-${entry.ageUnit}-${entry.maxAge}-${index}`}>
                        <dt>{entry.profile}</dt>
                        <dd>{formatBackupRetention(entry.maxAge, entry.ageUnit)}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="panel-copy">No automated retention schedule recorded.</p>
                )}

                {serverDetails.backupFiles.length > 0 ? (
                  <div>
                    <p className="eyebrow">Tracked Paths</p>
                    <ul className="issue-list server-meta-list">
                      {serverDetails.backupFiles.map((entry) => (
                        <li key={entry}>{entry}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </article>
            </div>
          ) : null}

          {canViewActivity || canManageSchedules ? (
            <div className="detail-grid">
              {canViewActivity ? (
                <article className="detail-card page-stack">
                  <div>
                    <p className="eyebrow">Recent Activity</p>
                    <p className="panel-copy">
                      Review the latest operator actions recorded for this server.
                    </p>
                  </div>
                  {activityStatus === "loading" ? (
                    <div className="status-banner">Loading activity history...</div>
                  ) : null}
                  {activityError ? (
                    <div className="status-banner status-banner-error" role="alert">
                      {activityError}
                    </div>
                  ) : null}
                  {activityRecords.length > 0 ? (
                    <div className="settings-grid" role="list" aria-label="Server activity">
                      {activityRecords.map((entry) => (
                        <article className="setting-card page-stack" key={entry.id} role="listitem">
                          <div className="server-card-header">
                            <div>
                              <h3>{entry.summary}</h3>
                              <p className="server-subtitle">{entry.actorName}</p>
                            </div>
                            <span className="pill">{entry.result}</span>
                          </div>
                          <dl className="detail-list">
                            <div>
                              <dt>Action</dt>
                              <dd>{entry.action}</dd>
                            </div>
                            <div>
                              <dt>Target</dt>
                              <dd>{entry.target}</dd>
                            </div>
                            <div>
                              <dt>Occurred</dt>
                              <dd>{formatIsoTimestamp(entry.occurredAt)}</dd>
                            </div>
                          </dl>
                        </article>
                      ))}
                    </div>
                  ) : activityStatus === "idle" ? (
                    <p className="panel-copy">No recent activity has been recorded yet.</p>
                  ) : null}
                </article>
              ) : null}

              {canManageSchedules ? (
                <article className="detail-card page-stack">
                  <div>
                    <p className="eyebrow">Automation</p>
                    <p className="panel-copy">
                      Author and manage recurring server operations without leaving the detail view.
                    </p>
                  </div>

                  {schedulesStatus === "loading" ? (
                    <div className="status-banner">Loading schedules...</div>
                  ) : null}
                  {scheduleMessage ? (
                    <div className="status-banner status-banner-success">{scheduleMessage}</div>
                  ) : null}
                  {schedulesError ? (
                    <div className="status-banner status-banner-error" role="alert">
                      {schedulesError}
                    </div>
                  ) : null}

                  <div className="settings-grid">
                    <article className="setting-card page-stack">
                      <p className="eyebrow">Create Schedule</p>
                      <label className="config-editor-label" htmlFor="schedule-name">
                        Schedule name
                      </label>
                      <input
                        className="command-input"
                        disabled={scheduleMutationStatus === "working"}
                        id="schedule-name"
                        onChange={(event) => setScheduleName(event.target.value)}
                        placeholder="Nightly Backup"
                        value={scheduleName}
                      />
                      <label className="config-editor-label" htmlFor="schedule-action">
                        Action
                      </label>
                      <select
                        className="command-input"
                        disabled={scheduleMutationStatus === "working"}
                        id="schedule-action"
                        onChange={(event) => setScheduleAction(event.target.value as LocalServerScheduleAction)}
                        value={scheduleAction}
                      >
                        <option value="restart">Restart</option>
                        <option value="backup">Backup</option>
                        <option value="update">Update</option>
                        <option value="command">Command</option>
                      </select>
                      <label className="config-editor-label" htmlFor="schedule-cadence">
                        Cadence
                      </label>
                      <input
                        className="command-input"
                        disabled={scheduleMutationStatus === "working"}
                        id="schedule-cadence"
                        onChange={(event) => setScheduleCadence(event.target.value)}
                        placeholder="Every Sunday at 09:00 UTC"
                        value={scheduleCadence}
                      />
                      {scheduleAction === "command" ? (
                        <>
                          <label className="config-editor-label" htmlFor="schedule-command">
                            Command preview
                          </label>
                          <input
                            className="command-input"
                            disabled={scheduleMutationStatus === "working"}
                            id="schedule-command"
                            onChange={(event) => setScheduleCommand(event.target.value)}
                            placeholder="say Server restarting in 5 minutes"
                            value={scheduleCommand}
                          />
                        </>
                      ) : null}
                      <button
                        className="action-button"
                        disabled={scheduleMutationStatus === "working"}
                        onClick={() => void handleCreateSchedule()}
                        type="button"
                      >
                        Create Schedule
                      </button>
                    </article>
                  </div>

                  {scheduleRecords.length > 0 ? (
                    <div className="settings-grid" role="list" aria-label="Server schedules">
                      {scheduleRecords.map((schedule) => (
                        <article className="setting-card page-stack" key={schedule.id} role="listitem">
                          <div className="server-card-header">
                            <div>
                              <h3>{schedule.name}</h3>
                              <p className="server-subtitle">{schedule.cadence}</p>
                            </div>
                            <span className="pill">{schedule.enabled ? "Enabled" : "Disabled"}</span>
                          </div>
                          <dl className="detail-list">
                            <div>
                              <dt>Action</dt>
                              <dd>{schedule.action}</dd>
                            </div>
                            <div>
                              <dt>Next run</dt>
                              <dd>{formatIsoTimestamp(schedule.nextRunAt)}</dd>
                            </div>
                            <div>
                              <dt>Last run</dt>
                              <dd>{formatIsoTimestamp(schedule.lastRunAt)}</dd>
                            </div>
                            <div>
                              <dt>Owner</dt>
                              <dd>{schedule.actorName}</dd>
                            </div>
                            {schedule.command ? (
                              <div>
                                <dt>Command</dt>
                                <dd>{schedule.command}</dd>
                              </div>
                            ) : null}
                          </dl>
                          <div className="button-row">
                            <button
                              className="action-button action-button-secondary"
                              disabled={scheduleMutationStatus === "working"}
                              onClick={() => void handleToggleSchedule(schedule)}
                              type="button"
                            >
                              {schedule.enabled ? "Disable" : "Enable"}
                            </button>
                            <button
                              className="action-button action-button-secondary"
                              disabled={scheduleMutationStatus === "working"}
                              onClick={() => void handleDeleteSchedule(schedule)}
                              type="button"
                            >
                              Delete Schedule
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : schedulesStatus === "idle" ? (
                    <p className="panel-copy">No automated schedules have been configured yet.</p>
                  ) : null}
                </article>
              ) : null}
            </div>
          ) : null}

          {missingRemoteControls.length > 0 ? (
            <article className="detail-card page-stack">
              <p className="eyebrow">Remote Policy</p>
              <p className="panel-copy">
                This authenticated account cannot access {missingRemoteControls.join(" and ")} for this server.
                Review the active session and controller-granted permissions in{" "}
                <Link className="text-link" to={remotePolicyReviewHref}>
                  Session & Auth
                </Link>
                .
              </p>
            </article>
          ) : null}

          <article className="detail-card page-stack">
            <div className="server-card-header">
              <div>
                <p className="eyebrow">Files</p>
                <p className="panel-copy">
                  {isRemoteDetail
                    ? "Browse the proxied server file tree through alphagsm-controller."
                    : "Browse and manage the local AlphaGSM server directory through the desktop bridge."}
                </p>
                {isRemoteDetail && !canManageFiles ? (
                  <p className="panel-copy">
                    This account can view the remote file surface but cannot create, edit, move, archive, or delete files.
                    Review controller-granted permissions in{" "}
                    <Link className="text-link" to={remotePolicyReviewHref}>
                      Session & Auth
                    </Link>
                    .
                  </p>
                ) : null}
              </div>
              <div className="button-row">
                <button
                  className="action-button action-button-secondary"
                  disabled={serverFilesStatus === "loading" || serverFilesPath.length === 0}
                  onClick={() => setServerFilesPath("")}
                  type="button"
                >
                  Root
                </button>
                <button
                  className="action-button action-button-secondary"
                  disabled={serverFilesStatus === "loading" || !serverFiles?.parentPath && serverFilesPath.length === 0}
                  onClick={() => setServerFilesPath(serverFiles?.parentPath ?? "")}
                  type="button"
                >
                  Up
                </button>
              </div>
            </div>

            <p className="panel-copy">
              Path: {serverFiles ? `${serverFiles.rootPath}${serverFiles.currentPath ? `/${serverFiles.currentPath}` : ""}` : serverDetails?.directory ?? "Unknown"}
            </p>

            {serverFilesStatus === "loading" ? (
              <div className="status-banner">Loading server files...</div>
            ) : null}

            {serverFilesError ? (
              <div className="status-banner status-banner-error" role="alert">
                {serverFilesError}
              </div>
            ) : null}

            {remoteFileActionMessage ? (
              <div className="status-banner status-banner-success">{remoteFileActionMessage}</div>
            ) : null}

            {remoteFileActionError ? (
              <div className="status-banner status-banner-error" role="alert">
                {remoteFileActionError}
              </div>
            ) : null}

            {canManageFiles ? (
              <div className="detail-grid">
                <article className="setting-card page-stack">
                  <p className="eyebrow">Create Directory</p>
                  <label className="config-editor-label" htmlFor="remote-directory-name">
                    Directory name
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-directory-name"
                    onChange={(event) => setNewRemoteDirectoryName(event.target.value)}
                    placeholder="configs"
                    value={newRemoteDirectoryName}
                  />
                  <button
                    className="action-button"
                    disabled={remoteFileActionStatus === "working"}
                    onClick={() => void handleRemoteDirectoryCreate()}
                    type="button"
                  >
                    Create Directory
                  </button>
                </article>

                <article className="setting-card page-stack">
                  <p className="eyebrow">Create File</p>
                  <label className="config-editor-label" htmlFor="remote-file-name">
                    File name
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-name"
                    onChange={(event) => setNewRemoteFileName(event.target.value)}
                    placeholder="notes.txt"
                    value={newRemoteFileName}
                  />
                  <label className="config-editor-label" htmlFor="remote-file-create-content">
                    Initial content
                  </label>
                  <textarea
                    className="config-editor"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-create-content"
                    onChange={(event) => setNewRemoteFileDraft(event.target.value)}
                    rows={6}
                    value={newRemoteFileDraft}
                  />
                  <button
                    className="action-button"
                    disabled={remoteFileActionStatus === "working"}
                    onClick={() => void handleRemoteFileCreate()}
                    type="button"
                  >
                    Create File
                  </button>
                </article>

                <article className="setting-card page-stack">
                  <p className="eyebrow">Upload File</p>
                  <label className="config-editor-label" htmlFor="remote-file-upload">
                    Upload file
                  </label>
                  <input
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-upload"
                    onChange={(event) => {
                      void handleRemoteFileUpload(event.target.files);
                      event.currentTarget.value = "";
                    }}
                    type="file"
                  />
                  <p className="panel-copy">
                    {isRemoteDetail
                      ? "Uploads land in the current path and are stored as UTF-8 text in the mock remote backend."
                      : "Uploads land in the current path and are written through the desktop bridge as UTF-8 text."}
                  </p>
                </article>

                <article className="setting-card page-stack">
                  <p className="eyebrow">Move Or Rename</p>
                  <label className="config-editor-label" htmlFor="remote-file-move-source">
                    Current path
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-move-source"
                    onChange={(event) => setMoveSourcePath(event.target.value)}
                    placeholder="cfg/server.cfg"
                    value={moveSourcePath}
                  />
                  <label className="config-editor-label" htmlFor="remote-file-move-destination">
                    Move destination path
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-move-destination"
                    onChange={(event) => setMoveDestinationPath(event.target.value)}
                    placeholder="cfg/server-renamed.cfg"
                    value={moveDestinationPath}
                  />
                  <button
                    className="action-button"
                    disabled={remoteFileActionStatus === "working"}
                    onClick={() => void handleMovePath()}
                    type="button"
                  >
                    Move Path
                  </button>
                </article>

                <article className="setting-card page-stack">
                  <p className="eyebrow">Archive</p>
                  <label className="config-editor-label" htmlFor="remote-file-archive-source">
                    Source path
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-archive-source"
                    onChange={(event) => setArchiveSourcePath(event.target.value)}
                    placeholder="cfg"
                    value={archiveSourcePath}
                  />
                  <label className="config-editor-label" htmlFor="remote-file-archive-destination">
                    Archive path
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-archive-destination"
                    onChange={(event) => setArchiveDestinationPath(event.target.value)}
                    placeholder="cfg.zip"
                    value={archiveDestinationPath}
                  />
                  <button
                    className="action-button"
                    disabled={remoteFileActionStatus === "working"}
                    onClick={() => void handleArchivePath()}
                    type="button"
                  >
                    Create Archive
                  </button>
                </article>

                <article className="setting-card page-stack">
                  <p className="eyebrow">Extract Archive</p>
                  <label className="config-editor-label" htmlFor="remote-file-extract-archive">
                    Archive path
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-extract-archive"
                    onChange={(event) => setExtractArchivePath(event.target.value)}
                    placeholder="cfg.zip"
                    value={extractArchivePath}
                  />
                  <label className="config-editor-label" htmlFor="remote-file-extract-destination">
                    Destination path
                  </label>
                  <input
                    className="command-input"
                    disabled={remoteFileActionStatus === "working"}
                    id="remote-file-extract-destination"
                    onChange={(event) => setExtractDestinationPath(event.target.value)}
                    placeholder="Current path"
                    value={extractDestinationPath}
                  />
                  <button
                    className="action-button"
                    disabled={remoteFileActionStatus === "working"}
                    onClick={() => void handleExtractArchive()}
                    type="button"
                  >
                    Extract Archive
                  </button>
                </article>
              </div>
            ) : null}

            {serverFiles && serverFiles.entries.length > 0 ? (
              <div className="settings-grid" role="list" aria-label="Server files">
                {serverFiles.entries.map((entry) => (
                  <article className="setting-card page-stack" key={entry.path} role="listitem">
                    <div className="server-card-header">
                      <div>
                        <h3>{entry.name}</h3>
                        <p className="server-subtitle">{entry.entryType === "directory" ? "Directory" : "File"}</p>
                      </div>
                      {entry.entryType === "directory" ? (
                        <div className="button-row">
                          <button
                            aria-label={`Open ${entry.path}`}
                            className="action-button action-button-secondary"
                            onClick={() => setServerFilesPath(entry.path)}
                            type="button"
                          >
                            Open
                          </button>
                          {canManageFiles ? (
                            <button
                              aria-label={`Archive ${entry.path}`}
                              className="action-button action-button-secondary"
                              disabled={remoteFileActionStatus === "working"}
                              onClick={() => queueArchivePath(entry.path)}
                              type="button"
                            >
                              Archive
                            </button>
                          ) : null}
                          {canManageFiles ? (
                            <button
                              aria-label={`Move ${entry.path}`}
                              className="action-button action-button-secondary"
                              disabled={remoteFileActionStatus === "working"}
                              onClick={() => queueMovePath(entry.path)}
                              type="button"
                            >
                              Move
                            </button>
                          ) : null}
                          {canManageFiles ? (
                            <button
                              aria-label={`Delete ${entry.path}`}
                              className="action-button action-button-secondary"
                              disabled={remoteFileActionStatus === "working"}
                              onClick={() => void handleRemotePathDelete(entry.path)}
                              type="button"
                            >
                              Delete
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="button-row">
                          <button
                            aria-label={`Download ${entry.path}`}
                            className="action-button action-button-secondary"
                            disabled={remoteFileActionStatus === "working"}
                            onClick={() => void handleFileDownload(entry.path)}
                            type="button"
                          >
                            Download
                          </button>
                          {canManageFiles ? (
                            <button
                              aria-label={`Edit ${entry.path}`}
                              className="action-button action-button-secondary"
                              onClick={() => setSelectedRemoteFilePath(entry.path)}
                              type="button"
                            >
                              Edit
                            </button>
                          ) : null}
                          {canManageFiles ? (
                            <button
                              aria-label={`Archive ${entry.path}`}
                              className="action-button action-button-secondary"
                              disabled={remoteFileActionStatus === "working"}
                              onClick={() => queueArchivePath(entry.path)}
                              type="button"
                            >
                              Archive
                            </button>
                          ) : null}
                          {canManageFiles && isArchivePath(entry.path) ? (
                            <button
                              aria-label={`Extract ${entry.path}`}
                              className="action-button action-button-secondary"
                              disabled={remoteFileActionStatus === "working"}
                              onClick={() => queueExtractPath(entry.path)}
                              type="button"
                            >
                              Extract
                            </button>
                          ) : null}
                          {canManageFiles ? (
                            <button
                              aria-label={`Move ${entry.path}`}
                              className="action-button action-button-secondary"
                              disabled={remoteFileActionStatus === "working"}
                              onClick={() => queueMovePath(entry.path)}
                              type="button"
                            >
                              Move
                            </button>
                          ) : null}
                          {canManageFiles ? (
                            <button
                              aria-label={`Delete ${entry.path}`}
                              className="action-button action-button-secondary"
                              disabled={remoteFileActionStatus === "working"}
                              onClick={() => void handleRemotePathDelete(entry.path)}
                              type="button"
                            >
                              Delete
                            </button>
                          ) : null}
                        </div>
                      )}
                    </div>
                    <dl className="detail-list">
                      <div>
                        <dt>Relative path</dt>
                        <dd>{entry.path}</dd>
                      </div>
                      <div>
                        <dt>Size</dt>
                        <dd>{formatFileSize(entry.sizeBytes)}</dd>
                      </div>
                      <div>
                        <dt>Modified</dt>
                        <dd>{formatModifiedTimestamp(entry.modifiedAtUnixMs)}</dd>
                      </div>
                    </dl>
                  </article>
                ))}
              </div>
            ) : null}

            {serverFilesStatus === "idle" && serverFiles && serverFiles.entries.length === 0 ? (
              <p className="panel-copy">No files or directories were reported for this path.</p>
            ) : null}

            {canManageFiles ? (
              <article className="setting-card page-stack">
                <p className="eyebrow">File Editor</p>
                <p className="panel-copy">
                  {selectedRemoteFilePath
                    ? `Editing ${selectedRemoteFilePath}`
                    : "Select a remote file from the list to edit its contents."}
                </p>

                {selectedRemoteFileStatus === "loading" ? (
                  <div className="status-banner">Loading remote file contents...</div>
                ) : null}

                {selectedRemoteFileError ? (
                  <div className="status-banner status-banner-error" role="alert">
                    {selectedRemoteFileError}
                  </div>
                ) : null}

                {selectedRemoteFileContent ? (
                  <>
                    <label className="config-editor-label" htmlFor="remote-file-editor">
                      File contents
                    </label>
                    <textarea
                      className="config-editor"
                      disabled={remoteFileActionStatus === "working" || !selectedRemoteFileContent.editable}
                      id="remote-file-editor"
                      onChange={(event) => setSelectedRemoteFileDraft(event.target.value)}
                      rows={12}
                      value={selectedRemoteFileDraft}
                    />
                    <div className="button-row">
                      <button
                        className="action-button action-button-secondary"
                        disabled={remoteFileActionStatus === "working"}
                        onClick={() => void handleFileDownload(selectedRemoteFileContent.path)}
                        type="button"
                      >
                        Download File
                      </button>
                      <button
                        className="action-button"
                        disabled={remoteFileActionStatus === "working" || !selectedRemoteFileContent.editable}
                        onClick={() => void handleRemoteFileSave()}
                        type="button"
                      >
                        Save File
                      </button>
                      <button
                        className="action-button action-button-secondary"
                        disabled={remoteFileActionStatus === "working"}
                        onClick={() => setSelectedRemoteFilePath(null)}
                        type="button"
                      >
                        Close Editor
                      </button>
                    </div>
                  </>
                ) : null}
              </article>
            ) : null}
          </article>

          {isRemoteDetail ? (
            <article className="detail-card page-stack">
              <p className="eyebrow">Authenticated Session</p>
              <dl className="detail-list">
                <div>
                  <dt>Actor</dt>
                  <dd>{screenshotScenario?.actorLabel ?? "Hosted API proxy"}</dd>
                </div>
                <div>
                  <dt>Players</dt>
                  <dd>{activeRemoteServer?.playerCount ?? 0}</dd>
                </div>
                <div>
                  <dt>Updated</dt>
                  <dd>{activeRemoteServer?.updatedAt ?? "Unknown"}</dd>
                </div>
              </dl>
            </article>
          ) : null}

          <article className="detail-card page-stack">
            <p className="eyebrow">Settings & Secrets</p>
            <p className="panel-copy">
              {settingsAvailable
                ? isRemoteDetail
                  ? "Edit proxied remote AlphaGSM settings here. Secret fields follow the same schema-backed contract as local settings."
                  : "Edit schema-backed AlphaGSM datastore values here. Secret fields are persisted through the server secrets split."
                : isRemoteDetail
                  ? "Remote settings editing is unavailable for this account on this server. Review controller-granted permissions in Session & Auth."
                  : "Settings editing requires a local AlphaGSM install."}
            </p>

            {settingsStatus === "loading" ? (
              <div className="status-banner">Loading schema-backed settings...</div>
            ) : null}

            {settingsAvailable && settingsModuleId ? (
              <p className="panel-copy">Module: {settingsModuleId}</p>
            ) : null}

            {settingsAvailable && settingsStatus === "idle" && visibleSettings.length > 0 ? (
              <div className="settings-grid" role="list" aria-label="Server settings">
                {visibleSettings.map((setting) => {
                  const inputId = `server-setting-${setting.canonicalKey}`;
                  return (
                    <article className="setting-card" key={setting.canonicalKey} role="listitem">
                      <div className="server-card-header">
                        <div>
                          <h3>{setting.canonicalKey}</h3>
                          <p className="server-subtitle">{setting.valueType || "string"}</p>
                        </div>
                        <span className="pill">{setting.hasValue ? "Configured" : "Unset"}</span>
                      </div>
                      {setting.description ? (
                        <p className="panel-copy">{setting.description}</p>
                      ) : null}
                      {setting.aliases.length > 0 ? (
                        <p className="panel-copy">Aliases: {setting.aliases.join(", ")}</p>
                      ) : null}
                      {setting.examples.length > 0 ? (
                        <p className="panel-copy">Examples: {setting.examples.join(", ")}</p>
                      ) : null}
                      <label className="form-field" htmlFor={inputId}>
                        <span className="config-editor-label">{setting.canonicalKey}</span>
                        <input
                          className="command-input"
                          disabled={!settingsAvailable || savingSettingKey === setting.canonicalKey}
                          id={inputId}
                          onChange={(event) =>
                            setSettingsDrafts((current) => ({
                              ...current,
                              [setting.canonicalKey]: event.target.value,
                            }))
                          }
                          type="text"
                          value={settingsDrafts[setting.canonicalKey] ?? ""}
                        />
                      </label>
                      <div className="button-row">
                        <button
                          className="action-button action-button-secondary"
                          disabled={!settingsAvailable || savingSettingKey === setting.canonicalKey}
                          onClick={() => void handleSaveSetting(setting)}
                          type="button"
                        >
                          {savingSettingKey === setting.canonicalKey ? "Saving..." : "Save"}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : null}

            {settingsAvailable && settingsStatus === "idle" && secretSettings.length > 0 ? (
              <div className="page-stack">
                <p className="eyebrow">Secret Fields</p>
                <div className="settings-grid" role="list" aria-label="Server secrets">
                  {secretSettings.map((setting) => {
                    const inputId = `server-setting-${setting.canonicalKey}`;
                    return (
                      <article className="setting-card" key={setting.canonicalKey} role="listitem">
                        <div className="server-card-header">
                          <div>
                            <h3>{setting.canonicalKey}</h3>
                            <p className="server-subtitle">secret</p>
                          </div>
                          <span className="pill">{setting.hasValue ? "Stored" : "Unset"}</span>
                        </div>
                        {setting.description ? (
                          <p className="panel-copy">{setting.description}</p>
                        ) : null}
                        <label className="form-field" htmlFor={inputId}>
                          <span className="config-editor-label">{setting.canonicalKey}</span>
                          <input
                            className="command-input"
                            disabled={!settingsAvailable || savingSettingKey === setting.canonicalKey}
                            id={inputId}
                            onChange={(event) =>
                              setSettingsDrafts((current) => ({
                                ...current,
                                [setting.canonicalKey]: event.target.value,
                              }))
                            }
                            type="password"
                            value={settingsDrafts[setting.canonicalKey] ?? ""}
                          />
                        </label>
                        <div className="button-row">
                          <button
                            className="action-button action-button-secondary"
                            disabled={!settingsAvailable || savingSettingKey === setting.canonicalKey}
                            onClick={() => void handleSaveSetting(setting)}
                            type="button"
                          >
                            {savingSettingKey === setting.canonicalKey ? "Saving..." : "Save Secret"}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {settingsAvailable && settingsStatus === "idle" && serverSettings.length === 0 ? (
              <p className="panel-copy">This module does not expose schema-backed settings yet.</p>
            ) : null}
          </article>

          <article className="detail-card page-stack">
            <p className="eyebrow">Mod State</p>
            <p className="panel-copy">
              {modControlsAvailable
                ? "Inspect desired mod sources, installed files, and the last apply result directly from AlphaGSM state."
                : isRemoteDetail
                  ? "Remote mod management is unavailable for this account on this server. Review controller-granted permissions in Session & Auth."
                  : "Mod state requires a local AlphaGSM install."}
            </p>

            {modStateStatus === "loading" ? (
              <div className="status-banner">Loading mod state...</div>
            ) : null}

            {modState && modState.supportsMod ? (
              <>
                <dl className="detail-list">
                  <div>
                    <dt>Enabled</dt>
                    <dd>{modState.enabled ? "Yes" : "No"}</dd>
                  </div>
                  <div>
                    <dt>Auto-apply</dt>
                    <dd>{modState.autoapply ? "Yes" : "No"}</dd>
                  </div>
                  <div>
                    <dt>Last apply</dt>
                    <dd>{modState.lastApply ?? "Never"}</dd>
                  </div>
                </dl>

                {Array.isArray(modState.errors) && modState.errors.length > 0 ? (
                  <ul className="issue-list">
                    {modState.errors.map((entry) => (
                      <li key={entry}>{entry}</li>
                    ))}
                  </ul>
                ) : null}

                <div className="detail-grid">
                  <article className="setting-card page-stack">
                    <p className="eyebrow">Desired</p>
                    {desiredModEntries.length > 0 ? (
                      <div className="mod-entry-list" role="list" aria-label="Desired mods">
                        {desiredModEntries.map((entry) => {
                          const entryKey = getDesiredModKey(entry.source, entry.index);
                          return (
                            <article className="mod-entry-card" key={entryKey} role="listitem">
                              <div className="server-card-header">
                                <div>
                                  <h3>{entry.requestedId}</h3>
                                  <p className="server-subtitle">
                                    {entry.resolvedId ?? "Pending resolution"}
                                  </p>
                                </div>
                                <span className="pill">{formatModSourceLabel(entry.source)}</span>
                              </div>
                              <dl className="detail-list">
                                <div>
                                  <dt>Requested</dt>
                                  <dd>{entry.requestedId}</dd>
                                </div>
                                {entry.resolvedId ? (
                                  <div>
                                    <dt>Resolved</dt>
                                    <dd>{entry.resolvedId}</dd>
                                  </div>
                                ) : null}
                                {entry.extra ? (
                                  <div>
                                    <dt>{getModExtraLabel(entry.source)}</dt>
                                    <dd>{entry.extra}</dd>
                                  </div>
                                ) : null}
                              </dl>
                              <div className="button-row">
                                <button
                                  className="action-button action-button-secondary"
                                  aria-label={`Edit desired mod ${entry.requestedId}`}
                                  disabled={runningModuleCommand === "mod" || mutatingDesiredMod === entryKey}
                                  onClick={() => handleEditDesiredMod(entry)}
                                  type="button"
                                >
                                  Edit
                                </button>
                                <button
                                  className="action-button action-button-secondary"
                                  disabled={runningModuleCommand === "mod" || mutatingDesiredMod === entryKey}
                                  onClick={() => void handleRemoveDesiredMod(entry)}
                                  type="button"
                                >
                                  {mutatingDesiredMod === entryKey ? "Removing..." : `Remove desired mod ${entry.requestedId}`}
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="panel-copy">No desired mods configured yet.</p>
                    )}
                  </article>

                  <article className="setting-card page-stack">
                    <p className="eyebrow">Installed</p>
                    {installedModEntries.length > 0 ? (
                      <div className="mod-entry-list" role="list" aria-label="Installed mods">
                        {installedModEntries.map((entry) => (
                          <article
                            className="mod-entry-card"
                            key={`${entry.source}:${entry.resolvedId}`}
                            role="listitem"
                          >
                            <div className="server-card-header">
                              <div>
                                <h3>{entry.resolvedId}</h3>
                                <p className="server-subtitle">{formatModSourceLabel(entry.source)}</p>
                              </div>
                              <span className="pill">Installed</span>
                            </div>
                            {entry.installedFiles.length > 0 ? (
                              <ul className="issue-list server-meta-list">
                                {entry.installedFiles.map((file) => (
                                  <li key={file}>{file}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="panel-copy">No installed file manifest captured yet.</p>
                            )}
                          </article>
                        ))}
                      </div>
                    ) : (
                      <p className="panel-copy">No installed mods are recorded yet.</p>
                    )}
                  </article>
                </div>
              </>
            ) : null}

            {modStateStatus === "idle" && modState && !modState.supportsMod ? (
              <p className="panel-copy">This server module does not expose AlphaGSM mod support.</p>
            ) : null}
          </article>

          <article className="detail-card page-stack">
            <p className="eyebrow">Module Commands</p>
            <p className="panel-copy">
              {modControlsAvailable
                ? "Run module-specific AlphaGSM commands such as update and mod without dropping to the CLI."
                : isRemoteDetail
                  ? "Remote module commands are unavailable for this account on this server. Review controller-granted permissions in Session & Auth."
                  : "Module commands require a local AlphaGSM install."}
            </p>

            {moduleCommandsStatus === "loading" ? (
              <div className="status-banner">Loading module commands...</div>
            ) : null}

            {modControlsAvailable && moduleCommandsModuleId ? (
              <p className="panel-copy">Module command source: {moduleCommandsModuleId}</p>
            ) : null}

            {modControlsAvailable && moduleCommandsStatus === "idle" && modCommand ? (
              <article className="setting-card page-stack">
                <div className="server-card-header">
                  <div>
                    <h3>Mod Management</h3>
                    <p className="server-subtitle">Natural controls for AlphaGSM mod workflows</p>
                  </div>
                  <span className="pill">Mod</span>
                </div>
                <p className="panel-copy">
                  {modCommand.description || "Manage mods through the module-provided AlphaGSM mod hook."}
                </p>

                <div className="action-grid" role="group" aria-label="Mod actions">
                  {MOD_ACTIONS.map((action) => (
                    <button
                      className="action-button action-button-secondary"
                      disabled={runningModuleCommand === "mod"}
                      key={action.value}
                      onClick={() => void handleRunModAction(action.value)}
                      type="button"
                    >
                      {action.label}
                    </button>
                  ))}
                </div>

                <div className="inline-form-row">
                  <label className="form-field" htmlFor="mod-source-select">
                    <span className="config-editor-label">Mod source</span>
                    <select
                      className="command-input"
                      disabled={runningModuleCommand === "mod" || availableModSources.length === 0}
                      id="mod-source-select"
                      onChange={(event) => {
                        setModAddSource(event.target.value);
                        setModExtra("");
                      }}
                      value={modAddSource}
                    >
                      {availableModSources.map((source) => (
                        <option key={source} value={source}>
                          {formatModSourceLabel(source)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="form-field" htmlFor="mod-identifier-input">
                    <span className="config-editor-label">{getModIdentifierLabel(modAddSource)}</span>
                    <input
                      className="command-input"
                      disabled={runningModuleCommand === "mod"}
                      id="mod-identifier-input"
                      onChange={(event) => setModIdentifier(event.target.value)}
                      placeholder={getModIdentifierLabel(modAddSource)}
                      type="text"
                      value={modIdentifier}
                    />
                  </label>
                </div>

                {sourceUsesExtraField(modAddSource) ? (
                  <label className="form-field" htmlFor="mod-extra-input">
                    <span className="config-editor-label">{getModExtraLabel(modAddSource)}</span>
                    <input
                      className="command-input"
                      disabled={runningModuleCommand === "mod"}
                      id="mod-extra-input"
                      onChange={(event) => setModExtra(event.target.value)}
                      placeholder={getModExtraLabel(modAddSource)}
                      type="text"
                      value={modExtra}
                    />
                  </label>
                ) : null}

                <div className="button-row">
                  <button
                    className="action-button"
                    disabled={
                      runningModuleCommand === "mod" ||
                      availableModSources.length === 0 ||
                      mutatingDesiredMod !== null
                    }
                    onClick={() => void handleAddModSource()}
                    type="button"
                  >
                    {runningModuleCommand === "mod"
                      ? "Running..."
                      : editingDesiredMod
                        ? "Update Desired Mod"
                        : "Add Mod Source"}
                  </button>
                  {editingDesiredMod ? (
                    <button
                      className="action-button action-button-secondary"
                      disabled={runningModuleCommand === "mod" || mutatingDesiredMod !== null}
                      onClick={handleCancelDesiredModEdit}
                      type="button"
                    >
                      Cancel Edit
                    </button>
                  ) : null}
                </div>
              </article>
            ) : null}

            {modControlsAvailable && moduleCommandsStatus === "idle" && genericModuleCommands.length > 0 ? (
              <div className="settings-grid" role="list" aria-label="Module commands">
                {genericModuleCommands.map((command) => {
                  const allArguments = [
                    ...command.requiredArguments,
                    ...command.optionalArguments,
                  ];

                  return (
                    <article className="setting-card page-stack" key={command.name} role="listitem">
                      <div className="server-card-header">
                        <div>
                          <h3>{command.name}</h3>
                          <p className="server-subtitle">
                            {command.requiredArguments.length} required · {command.optionalArguments.length} optional
                          </p>
                        </div>
                        <span className="pill">Module</span>
                      </div>
                      {command.description ? <p className="panel-copy">{command.description}</p> : null}
                      {allArguments.map((arg, index) => {
                        const inputId = `module-command-${command.name}-${index}`;
                        return (
                          <label className="form-field" htmlFor={inputId} key={inputId}>
                            <span className="config-editor-label">
                              {arg.name}
                              {arg.required ? " (required)" : " (optional)"}
                            </span>
                            <input
                              className="command-input"
                              disabled={runningModuleCommand === command.name}
                              id={inputId}
                              onChange={(event) =>
                                setModuleCommandDrafts((current) => {
                                  const next = [...(current[command.name] ?? [])];
                                  next[index] = event.target.value;
                                  return {
                                    ...current,
                                    [command.name]: next,
                                  };
                                })
                              }
                              placeholder={arg.description || arg.name}
                              type="text"
                              value={moduleCommandDrafts[command.name]?.[index] ?? ""}
                            />
                          </label>
                        );
                      })}
                      <div className="button-row">
                        <button
                          className="action-button action-button-secondary"
                          disabled={runningModuleCommand === command.name}
                          onClick={() => void handleRunModuleCommand(command)}
                          type="button"
                        >
                          {runningModuleCommand === command.name
                            ? "Running..."
                            : `Run ${command.name}`}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : null}

            {modControlsAvailable && moduleCommandsStatus === "idle" && moduleCommands.length === 0 ? (
              <p className="panel-copy">This module does not expose additional command hooks.</p>
            ) : null}

            {moduleCommandResult ? (
              <article className="command-output-panel">
                <div className="command-output-header">
                  <p className="eyebrow">Module Command Output</p>
                  <span className="panel-copy">
                    {moduleCommandResult.command} ({moduleCommandResult.success ? "ok" : failedLabel(moduleCommandResult.exitCode)})
                  </span>
                </div>
                <p className="command-preview">
                  {moduleCommandResult.command}
                  {moduleCommandResult.args.length > 0
                    ? ` ${moduleCommandResult.args.join(" ")}`
                    : ""}
                </p>
                <pre className="command-output-block">
                  {moduleCommandResult.stdout || "(no stdout)"}
                </pre>
                {moduleCommandResult.stderr ? (
                  <pre className="command-output-block command-output-error">
                    {moduleCommandResult.stderr}
                  </pre>
                ) : null}
              </article>
            ) : null}
          </article>

          <article className="detail-card page-stack">
            <p className="eyebrow">Operations tips</p>
            <p className="panel-copy">
              {isRemoteDetail
                ? "Use the server actions above to operate this server. Available file and configuration changes follow the permissions granted to your account."
                : "Use the server actions above to operate this server, then review its console output, files, and runtime configuration on this page."}
            </p>
          </article>
        </>
      ) : null}

      {showRemoteAccessCallout ? (
        <RemoteAccessCallout
          title="Sign In For Remote Server Details"
          message={remoteAuthAvailable
            ? "This route can resolve hosted remote server details through alphagsm-controller, but the desktop app is currently signed out. Open Session & Auth to sign in through Alpha Platform and load the remote server record."
            : "This route depends on the remote controller, but desktop sign-in is not configured yet. Open Session & Auth to review the current remote session setup."
          }
          to="/session"
        />
      ) : null}

      {(!isRemoteDetail || environment) && !server && status !== "loading" && !showRemoteAccessCallout ? (
        <article className="empty-state">
          <h3>Server record not found</h3>
          <p className="panel-copy">
            {liveRemoteEnabled
              ? "The selected server ID was not found in either the local fleet or the configured remote API."
              : "The selected server ID does not match the current discovered local fleet."}
          </p>
        </article>
      ) : null}
    </section>
  );
}
