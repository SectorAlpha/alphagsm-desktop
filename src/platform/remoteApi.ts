import { invoke } from "@tauri-apps/api/core";

import type { RemoteNode, ServerSummary } from "../domain/models";
import type {
  LocalServerActivityRecord,
  LocalServerCommandResult,
  LocalServerDetails,
  LocalServerFileListing,
  LocalServerModState,
  LocalServerModuleCommandResult,
  LocalServerModuleCommandsPayload,
  LocalServerScheduleAction,
  LocalServerScheduleMutationResult,
  LocalServerScheduleRecord,
  LocalServerSetting,
  LocalServerSettingUpdateResult,
  LocalServerSettingsPayload,
  MirroredServerCommandName,
} from "../features/local/api";
import { errorMessage } from "./errors";
import {
  AlphaPlatformError,
  clearRemoteAuthSession,
  getRemoteAuthSession,
  hasRemoteAuthSession,
  hydrateRemoteAuthSession,
  refreshRemoteAuthSession,
  remoteAuthSessionGeneration,
  type RemoteAuthSession,
} from "./remoteAuth";
import { isTauriRuntime } from "./runtime";

type RemoteNodeWire = {
  id: string;
  name: string;
  region: string;
  status: string;
  runtimeBackend?: string;
  runtime_backend?: string;
  serverCount?: number;
  server_count?: number;
  capacity: number;
  apiEndpoint?: string;
  api_endpoint?: string;
  updatedAt?: string;
  updated_at?: string;
};

type ServerSummaryWire = {
  id: string;
  name: string;
  location: string;
  status: string;
  runtimeBackend?: string;
  runtime_backend?: string;
  map?: string;
  playerCount?: number;
  player_count?: number;
  updatedAt?: string;
  updated_at?: string;
};

type RemoteServerDetailsWire = {
  id: string;
  nodeId?: string;
  node_id?: string;
  name: string;
  location: string;
  status: string;
  runtimeBackend?: string;
  runtime_backend?: string;
  moduleId?: string | null;
  module_id?: string | null;
  map?: string;
  playerCount?: number;
  player_count?: number;
  directory?: string | null;
  containerName?: string | null;
  container_name?: string | null;
  image?: string | null;
  networkMode?: string | null;
  network_mode?: string | null;
  version?: string | null;
  primaryPort?: number | null;
  primary_port?: number | null;
  queryPort?: number | null;
  query_port?: number | null;
  consoleSupported?: boolean;
  console_supported?: boolean;
  viewerPermissions?: ServerViewerPermissionsWire;
  viewer_permissions?: ServerViewerPermissionsWire;
  updatedAt?: string;
  updated_at?: string;
};

type ServerViewerPermissionsWire = {
  canManageFiles?: boolean;
  can_manage_files?: boolean;
  canRunCommands?: boolean;
  can_run_commands?: boolean;
  canEditSettings?: boolean;
  can_edit_settings?: boolean;
  canManageMods?: boolean;
  can_manage_mods?: boolean;
  canConnectConsole?: boolean;
  can_connect_console?: boolean;
  canViewActivity?: boolean;
  can_view_activity?: boolean;
  canManageSchedules?: boolean;
  can_manage_schedules?: boolean;
};

type ServerFileEntryWire = {
  name: string;
  path: string;
  entryType?: string;
  entry_type?: string;
  sizeBytes?: number | null;
  size_bytes?: number | null;
  modifiedAtUnixMs?: number | null;
  modified_at_unix_ms?: number | null;
};

type ServerFileListingWire = {
  rootPath?: string;
  root_path?: string;
  currentPath?: string;
  current_path?: string;
  parentPath?: string | null;
  parent_path?: string | null;
  entries: ServerFileEntryWire[];
};

type ServerFileContentWire = {
  name: string;
  path: string;
  content?: string | null;
  editable: boolean;
  sizeBytes?: number;
  size_bytes?: number;
  modifiedAtUnixMs?: number;
  modified_at_unix_ms?: number;
};

type ServerFileOperationWire = {
  path: string;
  entryType?: string;
  entry_type?: string;
  message: string;
};

type ServerDirectoryCreateWire = {
  parent_path: string | null;
  name: string;
};

type ServerFileCreateWire = {
  path: string;
  content: string;
};

type ServerFileUpdateWire = {
  path: string;
  content: string;
};

type ServerFileMoveWire = {
  source_path: string;
  destination_path: string;
};

type ServerFileArchiveWire = {
  source_path: string;
  destination_path: string;
};

type ServerFileExtractWire = {
  archive_path: string;
  destination_path?: string | null;
};

type ServerActivityWire = {
  id: string;
  actorName?: string;
  actor_name?: string;
  action: string;
  target: string;
  summary: string;
  result: "success" | "failed" | "info";
  occurredAt?: string;
  occurred_at?: string;
};

type ServerScheduleWire = {
  id: string;
  name: string;
  action: LocalServerScheduleAction;
  cadence: string;
  enabled: boolean;
  actorName?: string;
  actor_name?: string;
  nextRunAt?: string | null;
  next_run_at?: string | null;
  lastRunAt?: string | null;
  last_run_at?: string | null;
  command?: string | null;
};

type ServerScheduleCreateWire = {
  name: string;
  action: LocalServerScheduleAction;
  cadence: string;
  command?: string | null;
};

type ServerScheduleEnabledWire = {
  enabled: boolean;
};

type ServerScheduleMutationWire = {
  scheduleId?: string;
  schedule_id?: string;
  message: string;
};

type ServerCommandRequestWire = {
  command: MirroredServerCommandName;
  input?: string;
  lines?: number;
};

type JobResponseWire = {
  command: string;
  status: string;
  commandPreview?: string | null;
  command_preview?: string | null;
  stdoutExcerpt?: string | null;
  stdout_excerpt?: string | null;
  stderrExcerpt?: string | null;
  stderr_excerpt?: string | null;
  errorDetails?: string | null;
  error_details?: string | null;
};

type ServerSettingWire = {
  canonicalKey?: string;
  canonical_key?: string;
  storageKey?: string;
  storage_key?: string;
  description: string;
  valueType?: string;
  value_type?: string;
  applyTo?: string[];
  apply_to?: string[];
  aliases?: string[];
  secret: boolean;
  examples?: string[];
  hasValue?: boolean;
  has_value?: boolean;
  currentValue?: string | null;
  current_value?: string | null;
  displayValue?: string;
  display_value?: string;
};

type ServerSettingsPayloadWire = {
  serverId?: string;
  server_id?: string;
  moduleId?: string;
  module_id?: string;
  settings: ServerSettingWire[];
};

type ServerSettingUpdateRequestWire = {
  key: string;
  value: string;
};

type ServerSettingUpdateResponseWire = {
  serverId?: string;
  server_id?: string;
  canonicalKey?: string;
  canonical_key?: string;
  storageKey?: string;
  storage_key?: string;
  success: boolean;
  currentValue?: string | null;
  current_value?: string | null;
  displayValue?: string;
  display_value?: string;
};

type ServerModuleCommandArgumentWire = {
  name: string;
  description: string;
  required: boolean;
};

type ServerModuleCommandWire = {
  name: string;
  description: string;
  requiredArguments?: ServerModuleCommandArgumentWire[];
  required_arguments?: ServerModuleCommandArgumentWire[];
  optionalArguments?: ServerModuleCommandArgumentWire[];
  optional_arguments?: ServerModuleCommandArgumentWire[];
};

type ServerModuleCommandsPayloadWire = {
  serverId?: string;
  server_id?: string;
  moduleId?: string;
  module_id?: string;
  commands: ServerModuleCommandWire[];
};

type ServerModuleCommandRunRequestWire = {
  command: string;
  args: string[];
};

type ServerModuleCommandRunResponseWire = {
  serverId?: string;
  server_id?: string;
  command: string;
  args: string[];
  success: boolean;
  exitCode?: number;
  exit_code?: number;
  stdout: string;
  stderr: string;
};

type ServerModStateWire = {
  serverId?: string;
  server_id?: string;
  moduleId?: string;
  module_id?: string;
  supportsMod?: boolean;
  supports_mod?: boolean;
  enabled: boolean;
  autoapply: boolean;
  desired: unknown;
  installed: unknown;
  lastApply?: string | null;
  last_apply?: string | null;
  errors: string[];
};

export type RemoteServerDetails = ServerSummary & {
  nodeId: string | null;
  moduleId: string | null;
  viewerPermissions: {
    canManageFiles: boolean;
    canRunCommands: boolean;
    canEditSettings: boolean;
    canManageMods: boolean;
    canConnectConsole: boolean;
    canViewActivity: boolean;
    canManageSchedules: boolean;
  };
  details: LocalServerDetails;
};

export type RemoteServerFileContent = {
  name: string;
  path: string;
  content: string | null;
  editable: boolean;
  sizeBytes: number;
  modifiedAtUnixMs: number;
};

export type RemoteServerFileOperationResult = {
  path: string;
  entryType: "file" | "directory";
  message: string;
};

let hydratedControllerBaseUrl: string | null = null;
let controllerUrlGeneration = 0;

function browserControllerBaseUrl(): string {
  return (
    import.meta.env.VITE_ALPHAGSM_CONTROLLER_BASE_URL
    ?? import.meta.env.VITE_ALPHAGSM_API_BASE_URL
    ?? ""
  )
    .trim()
    .replace(/\/$/, "");
}

function getConfiguredRemoteApiBaseUrl(): string {
  if (hydratedControllerBaseUrl !== null) {
    return hydratedControllerBaseUrl;
  }

  return browserControllerBaseUrl();
}

export function getRemoteApiBaseUrl(): string {
  return getConfiguredRemoteApiBaseUrl();
}

export function rememberControllerBaseUrl(value: string): string {
  controllerUrlGeneration += 1;
  hydratedControllerBaseUrl = value.trim().replace(/\/$/, "");
  return hydratedControllerBaseUrl;
}

export async function hydrateControllerBaseUrl(): Promise<string> {
  if (!isTauriRuntime()) {
    return getRemoteApiBaseUrl();
  }

  const generation = controllerUrlGeneration;
  const saved = await invoke<string>("read_controller_base_url");
  if (generation !== controllerUrlGeneration) {
    return getRemoteApiBaseUrl();
  }
  return rememberControllerBaseUrl(saved ?? "");
}

export function isRemoteApiConfigured(): boolean {
  return getRemoteApiBaseUrl().length > 0 && hasRemoteAuthSession();
}

function normalizeRuntimeBackend(value: string | undefined): ServerSummary["runtimeBackend"] {
  switch (value) {
    case "docker":
    case "subprocess":
    case "unknown":
      return value;
    default:
      return "unknown";
  }
}

function normalizeNodeStatus(value: string | undefined): RemoteNode["status"] {
  switch (value) {
    case "online":
    case "degraded":
    case "offline":
    case "provisioning":
      return value;
    default:
      return "offline";
  }
}

function normalizeServerStatus(value: string | undefined): ServerSummary["status"] {
  switch (value) {
    case "running":
    case "stopped":
    case "provisioning":
    case "error":
      return value;
    default:
      return "error";
  }
}

function buildRemoteRequestHeaders(
  init: RequestInit | undefined,
  accessToken: string,
  refreshToken: string,
): Headers {
  const headers = new Headers(init?.headers ?? {});
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${accessToken}`);
  headers.set("X-Alpha-Platform-Refresh-Token", refreshToken);

  const isFormDataBody = typeof FormData !== "undefined" && init?.body instanceof FormData;
  if (!isFormDataBody && init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return headers;
}

async function sendRemoteRequest(
  baseUrl: string,
  path: string,
  init: RequestInit | undefined,
  accessToken: string,
  refreshToken: string,
): Promise<Response> {
  const headers = buildRemoteRequestHeaders(init, accessToken, refreshToken);
  try {
    return await fetch(`${baseUrl}${path}`, { ...init, headers });
  } catch {
    throw new Error(normalizeRemoteError("network", null).message);
  }
}

export type RemoteErrorKind = "auth" | "forbidden" | "validation" | "network" | "server";

const UNEXPECTED_RESPONSE = "The controller returned an unexpected response";

function redactSecrets(text: string): string {
  return text
    .replace(/(\w+:\/\/)[^\s/?#]*@/g, "$1")
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [hidden]");
}

/** The `detail` of a FastAPI error body: a string, a list of `msg` entries, or nothing usable. */
function remoteErrorDetail(payload: unknown): string {
  const detail = (payload as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") {
    return detail.trim();
  }
  if (!Array.isArray(detail)) {
    return "";
  }

  return detail
    .map((entry: unknown) => (entry as { msg?: unknown } | null)?.msg)
    .filter((msg): msg is string => typeof msg === "string" && msg.trim().length > 0)
    .join("; ");
}

/** Turns a controller failure into a message that is safe to show. `body` is raw text or parsed JSON. */
export function normalizeRemoteError(
  status: number | "network",
  body: unknown,
): { kind: RemoteErrorKind; message: string } {
  if (status === "network") {
    return { kind: "network", message: "Could not reach the controller. Check the connection and try again." };
  }
  if (status === 403) {
    return { kind: "forbidden", message: "You don't have access to operate this server." };
  }

  const kind: RemoteErrorKind = status === 401 ? "auth" : status >= 400 && status < 500 ? "validation" : "server";
  let payload = body;
  if (typeof body === "string") {
    try {
      payload = JSON.parse(body) as unknown;
    } catch {
      return { kind, message: UNEXPECTED_RESPONSE };
    }
  }

  const detail = remoteErrorDetail(payload);
  if (detail.startsWith("<")) {
    return { kind, message: UNEXPECTED_RESPONSE };
  }

  const fallback = kind === "auth"
    ? "The controller did not accept this sign-in. Sign in through Sector Alpha again."
    : `Remote API request failed with status ${status}.`;
  return { kind, message: errorMessage(redactSecrets(detail), fallback) };
}

async function throwIfRemoteError(response: Response): Promise<Response> {
  if (response.ok) {
    return response;
  }

  const body = await response.text().catch(() => "");
  throw new Error(normalizeRemoteError(response.status, body).message);
}

const REMOTE_SESSION_EXPIRED_ERROR =
  "Remote controller session expired. Sign in through Sector Alpha again.";
const REMOTE_SESSION_RENEWAL_ERROR = "Sector Alpha could not renew the session. Try again.";

let pendingRefresh: { generation: number; sent: string; session: Promise<RemoteAuthSession> } | null = null;

function currentBrowserSession(generation: number): RemoteAuthSession {
  const current = getRemoteAuthSession();
  if (generation !== remoteAuthSessionGeneration() || !current) {
    throw new Error(REMOTE_SESSION_EXPIRED_ERROR);
  }
  return current;
}

/** The session to retry with after `sent` got a 401. Only a rejected refresh token signs the user out. */
async function renewBrowserSession(sent: RemoteAuthSession, generation: number): Promise<RemoteAuthSession> {
  // Only another refresh in the same login may replace the pair we sent.
  const current = currentBrowserSession(generation);
  if (current.refreshToken !== sent.refreshToken) {
    return current;
  }

  // Refresh tokens rotate, so requests that expire together must share one refresh.
  if (pendingRefresh?.generation !== generation || pendingRefresh.sent !== sent.refreshToken) {
    const started = {
      generation,
      sent: sent.refreshToken,
      session: refreshRemoteAuthSession().finally(() => {
        if (pendingRefresh === started) pendingRefresh = null;
      }),
    };
    pendingRefresh = started;
  }
  try {
    await pendingRefresh.session;
    return currentBrowserSession(generation);
  } catch (error) {
    // Check before handling a rejection: an old refresh cannot clear a new login.
    const latest = currentBrowserSession(generation);
    if (latest.refreshToken !== sent.refreshToken) {
      return latest;
    }
    const rejected = error instanceof AlphaPlatformError && (error.status === 400 || error.status === 401);
    if (!rejected) {
      throw new Error(REMOTE_SESSION_RENEWAL_ERROR);
    }
    await clearRemoteAuthSession();
    throw new Error(REMOTE_SESSION_EXPIRED_ERROR);
  }
}

type RemoteHttpProxyResponse = {
  status: number;
  body: string;
};

function thrownMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return typeof error === "string" ? error : "";
}

function controllerRequestBody(body: BodyInit | null | undefined): string | null {
  if (body == null) {
    return null;
  }
  if (typeof body === "string") {
    return body;
  }
  if (body instanceof URLSearchParams) {
    return body.toString();
  }

  throw new Error("Desktop controller proxy only accepts string request bodies.");
}

async function invokeRemoteHttp(path: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  const body = controllerRequestBody(init?.body);
  const generation = remoteAuthSessionGeneration();

  try {
    const result = await invoke<RemoteHttpProxyResponse>("remote_http_request", {
      method,
      path,
      body,
    });
    return new Response(result.body, {
      status: result.status,
      headers: {
        "Content-Type": "application/json",
      },
    });
  } catch (error) {
    if (thrownMessage(error) === REMOTE_SESSION_EXPIRED_ERROR) {
      // A sign-in that landed while this refresh was failing owns the session now.
      if (generation === remoteAuthSessionGeneration()) {
        try {
          await clearRemoteAuthSession();
        } catch {
          // In-memory sign-out already happened. Keep the expired-session error.
        }
      }
      if (error instanceof Error) throw error;
      throw new Error(REMOTE_SESSION_EXPIRED_ERROR);
    }

    throw error;
  }
}

async function fetchRemote(path: string, init?: RequestInit): Promise<Response> {
  if (isTauriRuntime()) {
    return throwIfRemoteError(await invokeRemoteHttp(path, init));
  }

  const baseUrl = getConfiguredRemoteApiBaseUrl();
  if (!baseUrl) {
    throw new Error("Remote controller base URL is not configured.");
  }

  const generation = remoteAuthSessionGeneration();
  const session = getRemoteAuthSession() ?? await hydrateRemoteAuthSession();
  if (generation !== remoteAuthSessionGeneration()) {
    throw new Error(REMOTE_SESSION_EXPIRED_ERROR);
  }
  if (!session) {
    throw new Error("Remote controller session required. Sign in through Alpha Platform first.");
  }

  let response = await sendRemoteRequest(
    baseUrl,
    path,
    init,
    session.accessToken,
    session.refreshToken,
  );
  currentBrowserSession(generation);

  if (response.status === 401) {
    const renewed = await renewBrowserSession(session, generation);
    currentBrowserSession(generation);
    response = await sendRemoteRequest(
      baseUrl,
      path,
      init,
      renewed.accessToken,
      renewed.refreshToken,
    );
    currentBrowserSession(generation);
  }

  return throwIfRemoteError(response);
}

export async function fetchRemoteJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchRemote(path, init);
  try {
    return await response.json() as T;
  } catch {
    // The parser's own message quotes the body, which may be a proxy's HTML page.
    throw new Error(UNEXPECTED_RESPONSE);
  }
}

function mapRemoteServerSummary(server: ServerSummaryWire): ServerSummary {
  return {
    id: server.id,
    name: server.name,
    location: server.location === "local" ? "local" : "remote",
    status: normalizeServerStatus(server.status),
    runtimeBackend: normalizeRuntimeBackend(server.runtimeBackend ?? server.runtime_backend),
    map: server.map,
    playerCount: server.playerCount ?? server.player_count,
    updatedAt: server.updatedAt ?? server.updated_at ?? new Date(0).toISOString(),
  };
}

function mapRemoteNode(node: RemoteNodeWire): RemoteNode {
  return {
    id: node.id,
    name: node.name,
    region: node.region,
    status: normalizeNodeStatus(node.status),
    runtimeBackend: normalizeRuntimeBackend(node.runtimeBackend ?? node.runtime_backend),
    serverCount: node.serverCount ?? node.server_count ?? 0,
    capacity: node.capacity,
    apiEndpoint: node.apiEndpoint ?? node.api_endpoint ?? "",
    updatedAt: node.updatedAt ?? node.updated_at ?? new Date(0).toISOString(),
  };
}

function parseUpdatedAtUnixMs(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function mapRemoteServerDetails(server: RemoteServerDetailsWire): RemoteServerDetails {
  const updatedAt = server.updatedAt ?? server.updated_at ?? new Date(0).toISOString();
  const runtimeBackend = normalizeRuntimeBackend(server.runtimeBackend ?? server.runtime_backend);
  const moduleId = server.moduleId ?? server.module_id ?? null;
  const viewerPermissions = server.viewerPermissions ?? server.viewer_permissions ?? {};

  return {
    id: server.id,
    nodeId: server.nodeId ?? server.node_id ?? null,
    name: server.name,
    location: server.location === "local" ? "local" : "remote",
    status: normalizeServerStatus(server.status),
    runtimeBackend,
    map: server.map,
    playerCount: server.playerCount ?? server.player_count,
    updatedAt,
    moduleId,
    viewerPermissions: {
      canManageFiles: viewerPermissions.canManageFiles ?? viewerPermissions.can_manage_files ?? false,
      canRunCommands: viewerPermissions.canRunCommands ?? viewerPermissions.can_run_commands ?? false,
      canEditSettings: viewerPermissions.canEditSettings ?? viewerPermissions.can_edit_settings ?? false,
      canManageMods: viewerPermissions.canManageMods ?? viewerPermissions.can_manage_mods ?? false,
      canConnectConsole: viewerPermissions.canConnectConsole ?? viewerPermissions.can_connect_console ?? false,
      canViewActivity: viewerPermissions.canViewActivity ?? viewerPermissions.can_view_activity ?? false,
      canManageSchedules: viewerPermissions.canManageSchedules ?? viewerPermissions.can_manage_schedules ?? false,
    },
    details: {
      id: server.id,
      path: server.directory ?? server.id,
      module: moduleId,
      runtimeBackend,
      runtimeFamily: null,
      directory: server.directory ?? null,
      executableName: null,
      containerName: server.containerName ?? server.container_name ?? null,
      image: server.image ?? null,
      networkMode: server.networkMode ?? server.network_mode ?? null,
      stopMode: null,
      version: server.version ?? null,
      primaryPort: server.primaryPort ?? server.primary_port ?? null,
      queryPort: server.queryPort ?? server.query_port ?? null,
      mounts: [],
      ports: [],
      backupFiles: [],
      backupProfiles: [],
      backupSchedule: [],
      modifiedAtUnixMs: parseUpdatedAtUnixMs(updatedAt),
      consoleSupported: server.consoleSupported ?? server.console_supported ?? false,
    },
  };
}

function mapRemoteServerFileListing(listing: ServerFileListingWire): LocalServerFileListing {
  return {
    rootPath: listing.rootPath ?? listing.root_path ?? "",
    currentPath: listing.currentPath ?? listing.current_path ?? "",
    parentPath: listing.parentPath ?? listing.parent_path ?? null,
    entries: listing.entries.map((entry) => ({
      name: entry.name,
      path: entry.path,
      entryType: (entry.entryType ?? entry.entry_type ?? "file") === "directory"
        ? "directory"
        : "file",
      sizeBytes: entry.sizeBytes ?? entry.size_bytes ?? null,
      modifiedAtUnixMs: entry.modifiedAtUnixMs ?? entry.modified_at_unix_ms ?? null,
    })),
  };
}

function mapRemoteServerFileContent(content: ServerFileContentWire): RemoteServerFileContent {
  return {
    name: content.name,
    path: content.path,
    content: content.content ?? null,
    editable: content.editable,
    sizeBytes: content.sizeBytes ?? content.size_bytes ?? 0,
    modifiedAtUnixMs: content.modifiedAtUnixMs ?? content.modified_at_unix_ms ?? 0,
  };
}

function mapRemoteServerFileOperation(
  result: ServerFileOperationWire,
): RemoteServerFileOperationResult {
  return {
    path: result.path,
    entryType: (result.entryType ?? result.entry_type ?? "file") === "directory"
      ? "directory"
      : "file",
    message: result.message,
  };
}

function normalizeMirroredServerCommand(value: string | undefined): MirroredServerCommandName {
  switch (value) {
    case "start":
    case "stop":
    case "restart":
    case "status":
    case "info":
    case "logs":
    case "doctor":
    case "send":
      return value;
    default:
      return "status";
  }
}

function mapRemoteServerSetting(setting: ServerSettingWire): LocalServerSetting {
  return {
    canonicalKey: setting.canonicalKey ?? setting.canonical_key ?? "unknown",
    storageKey: setting.storageKey ?? setting.storage_key ?? "unknown",
    description: setting.description,
    valueType: setting.valueType ?? setting.value_type ?? "string",
    applyTo: [...(setting.applyTo ?? setting.apply_to ?? [])],
    aliases: [...(setting.aliases ?? [])],
    secret: setting.secret,
    examples: [...(setting.examples ?? [])],
    hasValue: setting.hasValue ?? setting.has_value ?? false,
    currentValue: setting.currentValue ?? setting.current_value ?? null,
    displayValue: setting.displayValue ?? setting.display_value ?? "",
  };
}

function mapRemoteServerSettingsPayload(payload: ServerSettingsPayloadWire): LocalServerSettingsPayload {
  return {
    serverId: payload.serverId ?? payload.server_id ?? "unknown",
    moduleId: payload.moduleId ?? payload.module_id ?? "unknown",
    settings: payload.settings.map(mapRemoteServerSetting),
  };
}

function mapRemoteServerSettingUpdate(
  result: ServerSettingUpdateResponseWire,
): LocalServerSettingUpdateResult {
  return {
    serverId: result.serverId ?? result.server_id ?? "unknown",
    canonicalKey: result.canonicalKey ?? result.canonical_key ?? "unknown",
    storageKey: result.storageKey ?? result.storage_key ?? "unknown",
    success: result.success,
    currentValue: result.currentValue ?? result.current_value ?? null,
    displayValue: result.displayValue ?? result.display_value ?? "",
  };
}

function mapRemoteJobResult(job: JobResponseWire): LocalServerCommandResult {
  const success = job.status === "completed";
  return {
    command: normalizeMirroredServerCommand(job.command),
    commandPreview:
      job.commandPreview ?? job.command_preview ?? `alphagsm remote ${job.command ?? "status"}`,
    success,
    exitCode: success ? 0 : 1,
    stdout: job.stdoutExcerpt ?? job.stdout_excerpt ?? "",
    stderr:
      job.stderrExcerpt ?? job.stderr_excerpt ?? job.errorDetails ?? job.error_details ?? "",
  };
}

function mapRemoteModuleCommandsPayload(
  payload: ServerModuleCommandsPayloadWire,
): LocalServerModuleCommandsPayload {
  return {
    serverId: payload.serverId ?? payload.server_id ?? "unknown",
    moduleId: payload.moduleId ?? payload.module_id ?? "unknown",
    commands: payload.commands.map((command) => ({
      name: command.name,
      description: command.description,
      requiredArguments: (command.requiredArguments ?? command.required_arguments ?? []).map((arg) => ({
        name: arg.name,
        description: arg.description,
        required: arg.required,
      })),
      optionalArguments: (command.optionalArguments ?? command.optional_arguments ?? []).map((arg) => ({
        name: arg.name,
        description: arg.description,
        required: arg.required,
      })),
    })),
  };
}

function mapRemoteModuleCommandResult(
  result: ServerModuleCommandRunResponseWire,
): LocalServerModuleCommandResult {
  return {
    serverId: result.serverId ?? result.server_id ?? "unknown",
    command: result.command,
    args: [...result.args],
    success: result.success,
    exitCode: result.exitCode ?? result.exit_code ?? 0,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function mapRemoteModState(state: ServerModStateWire): LocalServerModState {
  return {
    serverId: state.serverId ?? state.server_id ?? "unknown",
    moduleId: state.moduleId ?? state.module_id ?? "unknown",
    supportsMod: state.supportsMod ?? state.supports_mod ?? false,
    enabled: state.enabled,
    autoapply: state.autoapply,
    desired: state.desired,
    installed: state.installed,
    lastApply: state.lastApply ?? state.last_apply ?? null,
    errors: [...state.errors],
  };
}

function mapRemoteActivityRecord(record: ServerActivityWire): LocalServerActivityRecord {
  return {
    id: record.id,
    actorName: record.actorName ?? record.actor_name ?? "Unknown operator",
    action: record.action,
    target: record.target,
    summary: record.summary,
    result: record.result,
    occurredAt: record.occurredAt ?? record.occurred_at ?? new Date(0).toISOString(),
  };
}

function mapRemoteScheduleRecord(record: ServerScheduleWire): LocalServerScheduleRecord {
  return {
    id: record.id,
    name: record.name,
    action: record.action,
    cadence: record.cadence,
    enabled: record.enabled,
    actorName: record.actorName ?? record.actor_name ?? "Unknown operator",
    nextRunAt: record.nextRunAt ?? record.next_run_at ?? null,
    lastRunAt: record.lastRunAt ?? record.last_run_at ?? null,
    command: record.command ?? null,
  };
}

function mapRemoteScheduleMutation(
  result: ServerScheduleMutationWire,
): LocalServerScheduleMutationResult {
  return {
    scheduleId: result.scheduleId ?? result.schedule_id ?? "unknown",
    message: result.message,
  };
}

/**
 * Typed interface for the controller-mediated remote operations seam.
 *
 * When `VITE_ALPHAGSM_CONTROLLER_BASE_URL` is configured this resolves to
 * the live HTTP control plane. Preferred auth vars are controller access
 * and refresh token names; legacy bearer-token names still map into the
 * access token slot during migration. The target should be
 * `alphagsm-controller`, which then bridges to server-local `alphagsm-api`
 * instances as needed. Otherwise it falls back to the in-repo mock
 * inventory so desktop and browser previews keep working.
 */
export type RemoteApiClient = {
  /** List all remote game servers visible to the current actor. */
  listServers(): Promise<ServerSummary[]>;

  /** List all remote nodes in the infrastructure. */
  listNodes(): Promise<RemoteNode[]>;

  /** Read a single remote server detail record for hosted mode. */
  readServerDetails(serverId: string): Promise<RemoteServerDetails>;

  /** Run a mirrored command against the remote AlphaGSM server. */
  runServerCommand(
    serverId: string,
    command: MirroredServerCommandName,
    options?: { input?: string; lines?: number },
  ): Promise<LocalServerCommandResult>;

  /** Read remote server settings through the controller-backed remote seam. */
  readServerSettings(serverId: string): Promise<LocalServerSettingsPayload>;

  /** Save a remote server setting through controller-backed server-local capability. */
  updateServerSetting(
    serverId: string,
    key: string,
    value: string,
  ): Promise<LocalServerSettingUpdateResult>;

  /** Read remote module commands exposed by the AlphaGSM module. */
  readServerModuleCommands(serverId: string): Promise<LocalServerModuleCommandsPayload>;

  /** Run a remote module-specific AlphaGSM command. */
  runServerModuleCommand(
    serverId: string,
    command: string,
    args: string[],
  ): Promise<LocalServerModuleCommandResult>;

  /** Read remote mod desired/install state. */
  readServerModState(serverId: string): Promise<LocalServerModState>;

  /** Remove a desired mod entry from remote server state. */
  removeServerDesiredMod(
    serverId: string,
    source: string,
    index: number,
  ): Promise<LocalServerModState>;

  /** List remote server files via the controller-mediated server-local seam. */
  listServerFiles(serverId: string, relativePath?: string): Promise<LocalServerFileListing>;

  /** Read remote file content. Hosted editing should stay restricted to allowlisted paths. */
  readServerFileContent(serverId: string, relativePath: string): Promise<RemoteServerFileContent>;

  /** Create a directory only when the remote write policy allows it for that path. */
  createServerDirectory(
    serverId: string,
    parentPath: string | null,
    name: string,
  ): Promise<RemoteServerFileOperationResult>;

  /** Create a text file only within approved remote config or mod/plugin surfaces. */
  createServerFile(
    serverId: string,
    path: string,
    content: string,
  ): Promise<RemoteServerFileOperationResult>;

  /** Save a text file only within approved remote config or mod/plugin surfaces. */
  updateServerFile(
    serverId: string,
    path: string,
    content: string,
  ): Promise<RemoteServerFileOperationResult>;

  /** Upload a file only into approved remote config or mod/plugin surfaces. */
  uploadServerFile(
    serverId: string,
    targetPath: string | null,
    file: File,
  ): Promise<RemoteServerFileOperationResult>;

  /** Delete a remote path only when the controller/API policy allows it. */
  deleteServerPath(serverId: string, path: string): Promise<RemoteServerFileOperationResult>;

  /** Move or rename a remote path only when the controller/API policy allows it. */
  moveServerPath(
    serverId: string,
    sourcePath: string,
    destinationPath: string,
  ): Promise<RemoteServerFileOperationResult>;

  archiveServerPath(
    serverId: string,
    sourcePath: string,
    destinationPath: string,
  ): Promise<RemoteServerFileOperationResult>;

  extractServerArchive(
    serverId: string,
    archivePath: string,
    destinationPath?: string | null,
  ): Promise<RemoteServerFileOperationResult>;

  readServerActivity(serverId: string): Promise<LocalServerActivityRecord[]>;

  readServerSchedules(serverId: string): Promise<LocalServerScheduleRecord[]>;

  createServerSchedule(
    serverId: string,
    name: string,
    action: LocalServerScheduleAction,
    cadence: string,
    command?: string | null,
  ): Promise<LocalServerScheduleRecord>;

  setServerScheduleEnabled(
    serverId: string,
    scheduleId: string,
    enabled: boolean,
  ): Promise<LocalServerScheduleRecord>;

  deleteServerSchedule(
    serverId: string,
    scheduleId: string,
  ): Promise<LocalServerScheduleMutationResult>;
};

/**
 * Resolve the appropriate remote client for the current app mode.
 *
 * The live HTTP client is selected when a controller base URL is present.
 * Otherwise the mock adapter is used.
 */
export function getRemoteApiClient(): RemoteApiClient {
  return isRemoteApiConfigured() ? httpRemoteApiClient : mockRemoteApiClient;
}

const httpRemoteApiClient: RemoteApiClient = {
  async listServers() {
    const servers = await fetchRemoteJson<ServerSummaryWire[]>("/api/v1/servers");
    return servers.map(mapRemoteServerSummary);
  },
  async listNodes() {
    const nodes = await fetchRemoteJson<RemoteNodeWire[]>("/api/v1/nodes");
    return nodes.map(mapRemoteNode);
  },
  async readServerDetails(serverId) {
    const details = await fetchRemoteJson<RemoteServerDetailsWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}`,
    );
    return mapRemoteServerDetails(details);
  },
  async runServerCommand(serverId, command, options) {
    const job = await fetchRemoteJson<JobResponseWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/commands`,
      {
        method: "POST",
        body: JSON.stringify({
          command,
          input: options?.input,
          lines: options?.lines,
        } satisfies ServerCommandRequestWire),
      },
    );
    return mapRemoteJobResult(job);
  },
  async readServerSettings(serverId) {
    const payload = await fetchRemoteJson<ServerSettingsPayloadWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/settings`,
    );
    return mapRemoteServerSettingsPayload(payload);
  },
  async updateServerSetting(serverId, key, value) {
    const result = await fetchRemoteJson<ServerSettingUpdateResponseWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/settings`,
      {
        method: "PUT",
        body: JSON.stringify({ key, value } satisfies ServerSettingUpdateRequestWire),
      },
    );
    return mapRemoteServerSettingUpdate(result);
  },
  async readServerModuleCommands(serverId) {
    const payload = await fetchRemoteJson<ServerModuleCommandsPayloadWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/module-commands`,
    );
    return mapRemoteModuleCommandsPayload(payload);
  },
  async runServerModuleCommand(serverId, command, args) {
    const result = await fetchRemoteJson<ServerModuleCommandRunResponseWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/module-commands/run`,
      {
        method: "POST",
        body: JSON.stringify({ command, args } satisfies ServerModuleCommandRunRequestWire),
      },
    );
    return mapRemoteModuleCommandResult(result);
  },
  async readServerModState(serverId) {
    const payload = await fetchRemoteJson<ServerModStateWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/mod-state`,
    );
    return mapRemoteModState(payload);
  },
  async removeServerDesiredMod(serverId, source, index) {
    const payload = await fetchRemoteJson<ServerModStateWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/mod-state/desired?source=${encodeURIComponent(source)}&index=${index}`,
      { method: "DELETE" },
    );
    return mapRemoteModState(payload);
  },
  async listServerFiles(serverId, relativePath) {
    const query = relativePath ? `?path=${encodeURIComponent(relativePath)}` : "";
    const listing = await fetchRemoteJson<ServerFileListingWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files${query}`,
    );
    return mapRemoteServerFileListing(listing);
  },
  async readServerFileContent(serverId, relativePath) {
    const content = await fetchRemoteJson<ServerFileContentWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/content?path=${encodeURIComponent(relativePath)}`,
    );
    return mapRemoteServerFileContent(content);
  },
  async createServerDirectory(serverId, parentPath, name) {
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/directories`,
      {
        method: "POST",
        body: JSON.stringify({ parent_path: parentPath, name } satisfies ServerDirectoryCreateWire),
      },
    );
    return mapRemoteServerFileOperation(result);
  },
  async createServerFile(serverId, path, content) {
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/content`,
      {
        method: "POST",
        body: JSON.stringify({ path, content } satisfies ServerFileCreateWire),
      },
    );
    return mapRemoteServerFileOperation(result);
  },
  async updateServerFile(serverId, path, content) {
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/content`,
      {
        method: "PUT",
        body: JSON.stringify({ path, content } satisfies ServerFileUpdateWire),
      },
    );
    return mapRemoteServerFileOperation(result);
  },
  async uploadServerFile(serverId, targetPath, file) {
    const body = new FormData();
    if (targetPath) {
      body.append("target_path", targetPath);
    }
    body.append("file", file);
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/upload`,
      {
        method: "POST",
        body,
      },
    );
    return mapRemoteServerFileOperation(result);
  },
  async deleteServerPath(serverId, path) {
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files?path=${encodeURIComponent(path)}`,
      { method: "DELETE" },
    );
    return mapRemoteServerFileOperation(result);
  },
  async moveServerPath(serverId, sourcePath, destinationPath) {
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/move`,
      {
        method: "POST",
        body: JSON.stringify({
          source_path: sourcePath,
          destination_path: destinationPath,
        } satisfies ServerFileMoveWire),
      },
    );
    return mapRemoteServerFileOperation(result);
  },
  async archiveServerPath(serverId, sourcePath, destinationPath) {
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/archive`,
      {
        method: "POST",
        body: JSON.stringify({
          source_path: sourcePath,
          destination_path: destinationPath,
        } satisfies ServerFileArchiveWire),
      },
    );
    return mapRemoteServerFileOperation(result);
  },
  async extractServerArchive(serverId, archivePath, destinationPath) {
    const result = await fetchRemoteJson<ServerFileOperationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/files/extract`,
      {
        method: "POST",
        body: JSON.stringify({
          archive_path: archivePath,
          destination_path: destinationPath ?? null,
        } satisfies ServerFileExtractWire),
      },
    );
    return mapRemoteServerFileOperation(result);
  },
  async readServerActivity(serverId) {
    const payload = await fetchRemoteJson<ServerActivityWire[]>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/activity`,
    );
    return payload.map(mapRemoteActivityRecord);
  },
  async readServerSchedules(serverId) {
    const payload = await fetchRemoteJson<ServerScheduleWire[]>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/schedules`,
    );
    return payload.map(mapRemoteScheduleRecord);
  },
  async createServerSchedule(serverId, name, action, cadence, command) {
    const payload = await fetchRemoteJson<ServerScheduleWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/schedules`,
      {
        method: "POST",
        body: JSON.stringify({ name, action, cadence, command } satisfies ServerScheduleCreateWire),
      },
    );
    return mapRemoteScheduleRecord(payload);
  },
  async setServerScheduleEnabled(serverId, scheduleId, enabled) {
    const payload = await fetchRemoteJson<ServerScheduleWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/schedules/${encodeURIComponent(scheduleId)}/enabled`,
      {
        method: "POST",
        body: JSON.stringify({ enabled } satisfies ServerScheduleEnabledWire),
      },
    );
    return mapRemoteScheduleRecord(payload);
  },
  async deleteServerSchedule(serverId, scheduleId) {
    const payload = await fetchRemoteJson<ServerScheduleMutationWire>(
      `/api/v1/servers/${encodeURIComponent(serverId)}/schedules/${encodeURIComponent(scheduleId)}`,
      { method: "DELETE" },
    );
    return mapRemoteScheduleMutation(payload);
  },
};

// ---------------------------------------------------------------------------
// Mock implementation
// ---------------------------------------------------------------------------

const mockRemoteServers: ServerSummary[] = [
  {
    id: "remote-cs2-west-01",
    name: "CS2 West Ops",
    location: "remote",
    status: "running",
    runtimeBackend: "docker",
    map: "de_nuke",
    playerCount: 10,
    updatedAt: "2026-05-01T08:30:00.000Z",
  },
  {
    id: "remote-tf2-east-02",
    name: "TF2 East Staging",
    location: "remote",
    status: "provisioning",
    runtimeBackend: "docker",
    map: "cp_badlands",
    playerCount: 0,
    updatedAt: "2026-05-01T08:34:00.000Z",
  },
];

const mockRemoteNodes: RemoteNode[] = [
  {
    id: "node-west-01",
    name: "West Coast Primary",
    region: "us-west-2",
    status: "online",
    runtimeBackend: "docker",
    serverCount: 2,
    capacity: 8,
    apiEndpoint: "https://nodes.sector-alpha.net/west-01",
    updatedAt: "2026-05-04T09:00:00.000Z",
  },
  {
    id: "node-east-02",
    name: "East Coast Staging",
    region: "us-east-1",
    status: "degraded",
    runtimeBackend: "docker",
    serverCount: 1,
    capacity: 4,
    apiEndpoint: "https://nodes.sector-alpha.net/east-02",
    updatedAt: "2026-05-04T08:55:00.000Z",
  },
  {
    id: "node-eu-03",
    name: "EU Edge Node",
    region: "eu-west-1",
    status: "online",
    runtimeBackend: "docker",
    serverCount: 0,
    capacity: 6,
    apiEndpoint: "https://nodes.sector-alpha.net/eu-03",
    updatedAt: "2026-05-04T09:02:00.000Z",
  },
];

const mockRemoteServerDetails: Record<string, RemoteServerDetails> = {
  "remote-cs2-west-01": {
    id: "remote-cs2-west-01",
    nodeId: "node-west-01",
    name: "CS2 West Ops",
    location: "remote",
    status: "running",
    runtimeBackend: "docker",
    map: "de_nuke",
    playerCount: 10,
    updatedAt: "2026-05-01T08:30:00.000Z",
    moduleId: "cs2server",
    viewerPermissions: {
      canManageFiles: true,
      canRunCommands: true,
      canEditSettings: true,
      canManageMods: true,
      canConnectConsole: false,
      canViewActivity: true,
      canManageSchedules: true,
    },
    details: {
      id: "remote-cs2-west-01",
      path: "/srv/remote-cs2-west-01",
      module: "cs2server",
      runtimeBackend: "docker",
      runtimeFamily: null,
      directory: "/srv/remote-cs2-west-01",
      executableName: null,
      containerName: "alphagsm-remote-cs2-west-01",
      image: "ghcr.io/sectoralpha/alphagsm-steamcmd-linux-runtime:2026-04",
      networkMode: "overlay",
      stopMode: null,
      version: "1.40.2.3",
      primaryPort: 27015,
      queryPort: 27015,
      mounts: [],
      ports: [],
      backupFiles: [],
      backupProfiles: [],
      backupSchedule: [],
      modifiedAtUnixMs: parseUpdatedAtUnixMs("2026-05-01T08:30:00.000Z"),
      consoleSupported: false,
    },
  },
  "remote-tf2-east-02": {
    id: "remote-tf2-east-02",
    nodeId: "node-east-02",
    name: "TF2 East Staging",
    location: "remote",
    status: "provisioning",
    runtimeBackend: "docker",
    map: "cp_badlands",
    playerCount: 0,
    updatedAt: "2026-05-01T08:34:00.000Z",
    moduleId: "tf2",
    viewerPermissions: {
      canManageFiles: true,
      canRunCommands: true,
      canEditSettings: true,
      canManageMods: true,
      canConnectConsole: false,
      canViewActivity: true,
      canManageSchedules: true,
    },
    details: {
      id: "remote-tf2-east-02",
      path: "/srv/remote-tf2-east-02",
      module: "tf2",
      runtimeBackend: "docker",
      runtimeFamily: null,
      directory: "/srv/remote-tf2-east-02",
      executableName: null,
      containerName: "alphagsm-remote-tf2-east-02",
      image: "ghcr.io/sectoralpha/alphagsm-steamcmd-linux-runtime:2026-04",
      networkMode: "overlay",
      stopMode: null,
      version: "7561",
      primaryPort: 27018,
      queryPort: 27018,
      mounts: [],
      ports: [],
      backupFiles: [],
      backupProfiles: [],
      backupSchedule: [],
      modifiedAtUnixMs: parseUpdatedAtUnixMs("2026-05-01T08:34:00.000Z"),
      consoleSupported: false,
    },
  },
};

const mockRemoteServerSettings: Record<string, LocalServerSettingsPayload> = {
  "remote-cs2-west-01": {
    serverId: "remote-cs2-west-01",
    moduleId: "cs2server",
    settings: [
      {
        canonicalKey: "hostname",
        storageKey: "settings.hostname",
        description: "Public server name shown in listings and the client browser.",
        valueType: "string",
        applyTo: ["config"],
        aliases: ["server_name"],
        secret: false,
        examples: ["Sector Alpha Match Server"],
        hasValue: true,
        currentValue: "Sector Alpha CS2 West",
        displayValue: "Sector Alpha CS2 West",
      },
      {
        canonicalKey: "rcon_password",
        storageKey: "secrets.rcon_password",
        description: "Remote console password used by admin tooling.",
        valueType: "string",
        applyTo: ["secret"],
        aliases: [],
        secret: true,
        examples: [],
        hasValue: true,
        currentValue: "west-rcon-secret",
        displayValue: "west-rcon-secret",
      },
    ],
  },
  "remote-tf2-east-02": {
    serverId: "remote-tf2-east-02",
    moduleId: "tf2",
    settings: [
      {
        canonicalKey: "hostname",
        storageKey: "settings.hostname",
        description: "Public server name shown in listings and the client browser.",
        valueType: "string",
        applyTo: ["config"],
        aliases: [],
        secret: false,
        examples: ["Sector Alpha Payload Rotation"],
        hasValue: true,
        currentValue: "Sector Alpha TF2 East",
        displayValue: "Sector Alpha TF2 East",
      },
    ],
  },
};

const mockRemoteModuleCommands: Record<string, LocalServerModuleCommandsPayload> = {
  "remote-cs2-west-01": {
    serverId: "remote-cs2-west-01",
    moduleId: "cs2server",
    commands: [
      {
        name: "update",
        description: "Refresh the dedicated server payload through the module runtime.",
        requiredArguments: [],
        optionalArguments: [],
      },
      {
        name: "mod",
        description: "Manage server-side mods.",
        requiredArguments: [
          { name: "ACTION", description: "mod action", required: true },
        ],
        optionalArguments: [
          { name: "SOURCE", description: "source type", required: false },
          { name: "IDENTIFIER", description: "mod identifier", required: false },
        ],
      },
    ],
  },
};

const mockRemoteModStates: Record<string, LocalServerModState> = {
  "remote-cs2-west-01": {
    serverId: "remote-cs2-west-01",
    moduleId: "cs2server",
    supportsMod: true,
    enabled: true,
    autoapply: true,
    desired: {
      curated: [{ requested_id: "metamod", resolved_id: "metamod.stable" }],
      url: [
        {
          requested_id: "https://mods.example/cs2-admin-tools.zip",
          resolved_id: "url.321.cs2-admin-tools.zip",
          filename: "cs2-admin-tools.zip",
          source_type: "url",
        },
      ],
      gamebanana: [],
      moddb: [],
      workshop: [],
    },
    installed: [
      {
        source_type: "curated",
        resolved_id: "metamod.stable",
        installed_files: ["addons/metamod/bin/linuxsteamrt64/metamod.so"],
      },
    ],
    lastApply: "success",
    errors: [],
  },
};

const mockRemoteActivity: Record<string, LocalServerActivityRecord[]> = {
  "remote-cs2-west-01": [
    {
      id: "remote-activity-1",
      actorName: "Sector Alpha Ops",
      action: "command.restart",
      target: "remote-cs2-west-01",
      summary: "Restarted the CS2 west operations shard after a content sync.",
      result: "success",
      occurredAt: "2026-05-15T19:00:00.000Z",
    },
    {
      id: "remote-activity-2",
      actorName: "Sector Alpha Ops",
      action: "settings.update",
      target: "hostname",
      summary: "Updated the public hostname used in the server browser.",
      result: "success",
      occurredAt: "2026-05-15T17:20:00.000Z",
    },
  ],
  "remote-tf2-east-02": [
    {
      id: "remote-activity-3",
      actorName: "Sector Alpha Ops",
      action: "backup",
      target: "remote-tf2-east-02",
      summary: "Captured a staging backup before the next rollout.",
      result: "success",
      occurredAt: "2026-05-15T11:10:00.000Z",
    },
  ],
};

const mockRemoteSchedules: Record<string, LocalServerScheduleRecord[]> = {
  "remote-cs2-west-01": [
    {
      id: "remote-schedule-1",
      name: "Weekly Restart",
      action: "restart",
      cadence: "Every Sunday at 09:00 UTC",
      enabled: true,
      actorName: "Sector Alpha Ops",
      nextRunAt: "2026-05-17T09:00:00.000Z",
      lastRunAt: "2026-05-10T09:00:00.000Z",
      command: null,
    },
  ],
  "remote-tf2-east-02": [
    {
      id: "remote-schedule-2",
      name: "Nightly Backup",
      action: "backup",
      cadence: "Every day at 02:00 UTC",
      enabled: true,
      actorName: "Sector Alpha Ops",
      nextRunAt: "2026-05-17T02:00:00.000Z",
      lastRunAt: "2026-05-16T02:00:00.000Z",
      command: null,
    },
  ],
};

type MockRemoteStoredFile = {
  entryType: "file" | "directory";
  modifiedAtUnixMs: number;
  content: string | null;
};

type MockRemoteArchivePayload = {
  kind: string;
  sourcePath: string;
  entries: Array<{
    path: string;
    entryType: "file" | "directory";
    content: string | null;
  }>;
};

const MOCK_REMOTE_ARCHIVE_KIND = "alphagsm.mock.archive.v1";

const mockRemoteFileStore: Record<string, Record<string, MockRemoteStoredFile>> = {
  "remote-cs2-west-01": {
    cfg: { entryType: "directory", modifiedAtUnixMs: 1777602600000, content: null },
    addons: { entryType: "directory", modifiedAtUnixMs: 1777602200000, content: null },
    "addons/metamod": { entryType: "directory", modifiedAtUnixMs: 1777602000000, content: null },
    "cfg/server.cfg": {
      entryType: "file",
      modifiedAtUnixMs: 1777602720000,
      content: 'hostname "Sector Alpha CS2 West"\nsv_password ""\n',
    },
    "cfg/mapcycle.txt": {
      entryType: "file",
      modifiedAtUnixMs: 1777602360000,
      content: "de_nuke\nde_inferno\nde_ancient\n",
    },
    "cs2.log": {
      entryType: "file",
      modifiedAtUnixMs: 1777604280000,
      content: "[09:18:43] server heartbeat stable\n[09:18:44] players: 10\n",
    },
  },
  "remote-tf2-east-02": {
    tf: { entryType: "directory", modifiedAtUnixMs: 1777600800000, content: null },
    "tf/cfg": { entryType: "directory", modifiedAtUnixMs: 1777593600000, content: null },
    "tf/maps": { entryType: "directory", modifiedAtUnixMs: 1777514400000, content: null },
    "tf/cfg/server.cfg": {
      entryType: "file",
      modifiedAtUnixMs: 1777597200000,
      content: 'hostname "Sector Alpha TF2 East"\nmp_timelimit 30\n',
    },
    "tf/cfg/motd.txt": {
      entryType: "file",
      modifiedAtUnixMs: 1777432800000,
      content: "Welcome to Sector Alpha TF2 East.\n",
    },
    "console.log": {
      entryType: "file",
      modifiedAtUnixMs: 1777604100000,
      content: "L 05/01/2026 - 09:18:43: Heartbeat stable\n",
    },
  },
};

function normalizeMockPath(relativePath?: string | null): string {
  const raw = relativePath ?? "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("/")) {
    throw new Error("Absolute server file paths are not allowed.");
  }
  const parts = trimmed.split("/").filter((part) => part.length > 0 && part !== ".");
  if (parts.some((part) => part === "..")) {
    throw new Error("Parent directory traversal is not allowed.");
  }
  return parts.join("/");
}

function mockPathParent(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function listMockRemoteServerFiles(serverId: string, relativePath?: string): LocalServerFileListing {
  const store = mockRemoteFileStore[serverId] ?? {};
  const currentPath = normalizeMockPath(relativePath);
  if (currentPath) {
    const currentEntry = store[currentPath];
    if (!currentEntry) {
      throw new Error("Remote file path not found.");
    }
    if (currentEntry.entryType !== "directory") {
      throw new Error("Remote file path is not a directory.");
    }
  }

  const entries = Object.entries(store)
    .filter(([path]) => mockPathParent(path) === currentPath)
    .map(([path, entry]) => ({
      name: path.split("/").pop() ?? path,
      path,
      entryType: entry.entryType,
      sizeBytes: entry.entryType === "file" ? new TextEncoder().encode(entry.content ?? "").length : null,
      modifiedAtUnixMs: entry.modifiedAtUnixMs,
    }))
    .sort((left, right) => {
      if (left.entryType !== right.entryType) {
        return left.entryType === "directory" ? -1 : 1;
      }
      return left.name.localeCompare(right.name);
    });

  return {
    rootPath: mockRemoteServerDetails[serverId]?.details.directory ?? `/srv/${serverId}`,
    currentPath,
    parentPath: currentPath.length > 0 ? mockPathParent(currentPath) : null,
    entries,
  };
}

function readMockRemoteServerFileContent(
  serverId: string,
  relativePath: string,
): RemoteServerFileContent {
  const path = normalizeMockPath(relativePath);
  const entry = mockRemoteFileStore[serverId]?.[path];
  if (!entry || entry.entryType !== "file") {
    throw new Error("Remote file path not found.");
  }

  return {
    name: path.split("/").pop() ?? path,
    path,
    content: entry.content,
    editable: true,
    sizeBytes: new TextEncoder().encode(entry.content ?? "").length,
    modifiedAtUnixMs: entry.modifiedAtUnixMs,
  };
}

function ensureMockDirectoryExists(serverId: string, relativePath?: string | null) {
  const path = normalizeMockPath(relativePath);
  if (!path) {
    return;
  }
  const entry = mockRemoteFileStore[serverId]?.[path];
  if (!entry || entry.entryType !== "directory") {
    throw new Error("Target path is not a directory.");
  }
}

function ensureMockDirectoryChain(serverId: string, relativePath?: string | null) {
  const path = normalizeMockPath(relativePath);
  if (!path) {
    return;
  }

  const store = (mockRemoteFileStore[serverId] ??= {});
  const parts = path.split("/").filter(Boolean);
  let currentPath = "";
  for (const part of parts) {
    currentPath = currentPath ? `${currentPath}/${part}` : part;
    const entry = store[currentPath];
    if (!entry) {
      store[currentPath] = {
        entryType: "directory",
        modifiedAtUnixMs: Date.now(),
        content: null,
      };
      continue;
    }
    if (entry.entryType !== "directory") {
      throw new Error("Target path is not a directory.");
    }
  }
}

function createMockOperation(
  serverId: string,
  entryType: "file" | "directory",
  path: string,
  content: string | null,
  message: string,
): RemoteServerFileOperationResult {
  const store = (mockRemoteFileStore[serverId] ??= {});
  store[path] = {
    entryType,
    modifiedAtUnixMs: Date.now(),
    content,
  };
  return { path, entryType, message };
}

function archiveMockRemoteServerPath(
  serverId: string,
  sourcePath: string,
  destinationPath: string,
): RemoteServerFileOperationResult {
  const normalizedSource = normalizeMockPath(sourcePath);
  const normalizedDestination = normalizeMockPath(destinationPath);
  if (!normalizedSource) {
    throw new Error("Archiving the server root is not allowed.");
  }
  if (!normalizedDestination) {
    throw new Error("Destination file path is required.");
  }

  const store = (mockRemoteFileStore[serverId] ??= {});
  const existing = store[normalizedSource];
  if (!existing) {
    throw new Error("Remote file path not found.");
  }
  ensureMockDirectoryExists(serverId, mockPathParent(normalizedDestination));
  if (store[normalizedDestination]) {
    throw new Error("Remote file path already exists.");
  }

  const payload: MockRemoteArchivePayload = {
    kind: MOCK_REMOTE_ARCHIVE_KIND,
    sourcePath: normalizedSource,
    entries: Object.entries(store)
      .filter(([path]) => path === normalizedSource || path.startsWith(`${normalizedSource}/`))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([path, entry]) => ({
        path,
        entryType: entry.entryType,
        content: entry.content,
      })),
  };

  return createMockOperation(
    serverId,
    "file",
    normalizedDestination,
    JSON.stringify(payload, null, 2),
    `Archived ${existing.entryType} ${normalizedSource} to ${normalizedDestination}.`,
  );
}

function extractMockRemoteServerArchive(
  serverId: string,
  archivePath: string,
  destinationPath?: string | null,
): RemoteServerFileOperationResult {
  const normalizedArchivePath = normalizeMockPath(archivePath);
  const normalizedDestinationPath = normalizeMockPath(destinationPath);
  const store = (mockRemoteFileStore[serverId] ??= {});
  const archiveEntry = store[normalizedArchivePath];
  if (!archiveEntry || archiveEntry.entryType !== "file" || archiveEntry.content === null) {
    throw new Error("Requested archive path is not a file.");
  }

  let payload: MockRemoteArchivePayload;
  try {
    payload = JSON.parse(archiveEntry.content) as MockRemoteArchivePayload;
  } catch {
    throw new Error("Requested archive was not created by the current mock remote file manager.");
  }
  if (payload.kind !== MOCK_REMOTE_ARCHIVE_KIND) {
    throw new Error("Requested archive was not created by the current mock remote file manager.");
  }

  if (normalizedDestinationPath) {
    const existingDestination = store[normalizedDestinationPath];
    if (existingDestination && existingDestination.entryType !== "directory") {
      throw new Error("Target path is not a directory.");
    }
  }
  ensureMockDirectoryChain(serverId, normalizedDestinationPath);

  const extractedEntries = payload.entries.map((entry) => {
    const normalizedEntryPath = normalizeMockPath(entry.path);
    if (!normalizedEntryPath) {
      throw new Error("Requested archive payload is invalid.");
    }
    const nextPath = normalizedDestinationPath
      ? `${normalizedDestinationPath}/${normalizedEntryPath}`
      : normalizedEntryPath;
    if (store[nextPath]) {
      throw new Error(`Archive extraction would overwrite ${nextPath}.`);
    }
    return {
      path: nextPath,
      entryType: entry.entryType,
      content: entry.entryType === "directory" ? null : entry.content,
    };
  });

  for (const entry of extractedEntries) {
    ensureMockDirectoryChain(serverId, mockPathParent(entry.path));
    store[entry.path] = {
      entryType: entry.entryType,
      modifiedAtUnixMs: Date.now(),
      content: entry.content,
    };
  }

  const destinationLabel = normalizedDestinationPath || "the current path";
  return {
    path: normalizedDestinationPath,
    entryType: "directory",
    message: `Extracted archive ${normalizedArchivePath} into ${destinationLabel}.`,
  };
}

function cloneMockRemoteSettings(serverId: string): LocalServerSettingsPayload {
  const payload = mockRemoteServerSettings[serverId];
  if (!payload) {
    throw new Error("Remote server settings were not found.");
  }
  return {
    serverId: payload.serverId,
    moduleId: payload.moduleId,
    settings: payload.settings.map((setting) => ({
      ...setting,
      applyTo: [...setting.applyTo],
      aliases: [...setting.aliases],
      examples: [...setting.examples],
    })),
  };
}

function cloneMockRemoteModuleCommands(serverId: string): LocalServerModuleCommandsPayload {
  const payload = mockRemoteModuleCommands[serverId];
  if (!payload) {
    throw new Error("Remote module commands were not found.");
  }
  return {
    serverId: payload.serverId,
    moduleId: payload.moduleId,
    commands: payload.commands.map((command) => ({
      name: command.name,
      description: command.description,
      requiredArguments: command.requiredArguments.map((arg) => ({ ...arg })),
      optionalArguments: command.optionalArguments.map((arg) => ({ ...arg })),
    })),
  };
}

function cloneMockRemoteModState(serverId: string): LocalServerModState {
  const payload = mockRemoteModStates[serverId];
  if (!payload) {
    throw new Error("Remote mod state was not found.");
  }
  return {
    serverId: payload.serverId,
    moduleId: payload.moduleId,
    supportsMod: payload.supportsMod,
    enabled: payload.enabled,
    autoapply: payload.autoapply,
    desired: structuredClone(payload.desired),
    installed: structuredClone(payload.installed),
    lastApply: payload.lastApply,
    errors: [...payload.errors],
  };
}

function cloneMockRemoteActivity(serverId: string): LocalServerActivityRecord[] {
  return (mockRemoteActivity[serverId] ?? []).map((entry) => ({ ...entry }));
}

function cloneMockRemoteSchedules(serverId: string): LocalServerScheduleRecord[] {
  return (mockRemoteSchedules[serverId] ?? []).map((entry) => ({ ...entry }));
}

function appendMockRemoteActivity(serverId: string, entry: LocalServerActivityRecord) {
  const entries = (mockRemoteActivity[serverId] ??= []);
  entries.unshift(entry);
  entries.splice(12);
}

function updateMockRemoteServerStatus(
  serverId: string,
  status: ServerSummary["status"],
) {
  const detailRecord = mockRemoteServerDetails[serverId];
  if (detailRecord) {
    detailRecord.status = status;
  }

  const summaryRecord = mockRemoteServers.find((server) => server.id === serverId);
  if (summaryRecord) {
    summaryRecord.status = status;
  }
}

function runMockRemoteServerCommand(
  serverId: string,
  command: MirroredServerCommandName,
  options?: { input?: string; lines?: number },
): LocalServerCommandResult {
  const server = mockRemoteServerDetails[serverId];
  if (!server) {
    throw new Error("Remote server not found.");
  }

  if (command === "start") {
    updateMockRemoteServerStatus(serverId, "running");
  } else if (command === "stop") {
    updateMockRemoteServerStatus(serverId, "stopped");
  } else if (command === "restart") {
    updateMockRemoteServerStatus(serverId, "running");
  }

  let commandPreview = `alphagsm ${serverId} ${command}`;
  if (command === "logs" && options?.lines) {
    commandPreview += ` -n ${options.lines}`;
  }
  if (command === "send" && options?.input) {
    commandPreview += ` ${options.input}`;
  }

  let stdout = `Remote ${command} accepted for ${serverId}.\n`;
  if (command === "status") {
    stdout = `${server.name} is ${server.status}.\n`;
  } else if (command === "logs") {
    const lineCount = options?.lines ?? 50;
    stdout =
      `[${serverId}] tail -n ${lineCount}\n` +
      "L 05/06/2026 - 10:13:24: Remote job heartbeat stable\n" +
      "L 05/06/2026 - 10:13:25: Waiting for live node runner integration\n";
  } else if (command === "send" && options?.input) {
    stdout = `Console input accepted for ${serverId}: ${options.input}\n`;
  }

  return {
    command,
    commandPreview,
    success: true,
    exitCode: 0,
    stdout,
    stderr: "",
  };
}

const mockRemoteApiClient: RemoteApiClient = {
  listServers: () => Promise.resolve(mockRemoteServers.map((s) => ({ ...s }))),
  listNodes: () => Promise.resolve(mockRemoteNodes.map((n) => ({ ...n }))),
  readServerDetails: (serverId) => {
    const record = mockRemoteServerDetails[serverId];
    if (!record) {
      return Promise.reject(new Error("Remote server not found."));
    }
    return Promise.resolve({
      ...record,
      viewerPermissions: {
        ...record.viewerPermissions,
      },
      details: {
        ...record.details,
        mounts: [...record.details.mounts],
        ports: [...record.details.ports],
        backupFiles: [...record.details.backupFiles],
        backupProfiles: record.details.backupProfiles.map((profile) => ({
          ...profile,
          targets: [...profile.targets],
        })),
        backupSchedule: record.details.backupSchedule.map((entry) => ({ ...entry })),
      },
    });
  },
  runServerCommand: (serverId, command, options) => {
    try {
      return Promise.resolve(runMockRemoteServerCommand(serverId, command, options));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  readServerSettings: (serverId) => {
    try {
      return Promise.resolve(cloneMockRemoteSettings(serverId));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  updateServerSetting: (serverId, key, value) => {
    try {
      const payload = mockRemoteServerSettings[serverId];
      if (!payload) {
        throw new Error("Remote server settings were not found.");
      }
      const target = payload.settings.find((setting) => setting.canonicalKey === key);
      if (!target) {
        throw new Error("Remote server setting was not found.");
      }
      target.currentValue = value;
      target.displayValue = value;
      target.hasValue = value.length > 0;
      return Promise.resolve({
        serverId,
        canonicalKey: target.canonicalKey,
        storageKey: target.storageKey,
        success: true,
        currentValue: target.currentValue,
        displayValue: target.displayValue,
      });
    } catch (error) {
      return Promise.reject(error);
    }
  },
  readServerModuleCommands: (serverId) => {
    try {
      return Promise.resolve(cloneMockRemoteModuleCommands(serverId));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  runServerModuleCommand: (serverId, command, args) => {
    try {
      if (!mockRemoteModuleCommands[serverId]?.commands.some((entry) => entry.name === command)) {
        throw new Error("Remote module command was not found.");
      }

      const state = mockRemoteModStates[serverId];
      let stdout = `Remote module command ${command} accepted for ${serverId}.\n`;
      if (command === "mod" && args[0] === "list") {
        stdout = "Desired mods: []\nInstalled mods: []\n";
      } else if (command === "mod" && args.length >= 3 && state) {
        const source = args[1];
        const identifier = args[2];
        const desiredRecord = state.desired as Record<string, unknown>;
        const sourceEntries = Array.isArray(desiredRecord[source]) ? desiredRecord[source] as Array<unknown> : [];
        sourceEntries.push({ requested_id: identifier, resolved_id: `${source}.${identifier}` });
        desiredRecord[source] = sourceEntries;
        stdout = `Added remote desired mod ${identifier}.\n`;
      }

      return Promise.resolve({
        serverId,
        command,
        args: [...args],
        success: true,
        exitCode: 0,
        stdout,
        stderr: "",
      });
    } catch (error) {
      return Promise.reject(error);
    }
  },
  readServerModState: (serverId) => {
    try {
      return Promise.resolve(cloneMockRemoteModState(serverId));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  removeServerDesiredMod: (serverId, source, index) => {
    try {
      const state = mockRemoteModStates[serverId];
      if (!state) {
        throw new Error("Remote mod state was not found.");
      }
      const desiredRecord = state.desired as Record<string, unknown>;
      const sourceEntries = desiredRecord[source];
      if (!Array.isArray(sourceEntries) || index < 0 || index >= sourceEntries.length) {
        throw new Error("Remote desired mod entry was not found.");
      }
      sourceEntries.splice(index, 1);
      return Promise.resolve(cloneMockRemoteModState(serverId));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  listServerFiles: (serverId, relativePath) => {
    try {
      return Promise.resolve(listMockRemoteServerFiles(serverId, relativePath));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  readServerFileContent: (serverId, relativePath) => {
    try {
      return Promise.resolve(readMockRemoteServerFileContent(serverId, relativePath));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  createServerDirectory: (serverId, parentPath, name) => {
    try {
      ensureMockDirectoryExists(serverId, parentPath);
      const normalizedName = normalizeMockPath(name);
      if (!normalizedName || normalizedName.includes("/")) {
        throw new Error("Server file name must be a single path segment.");
      }
      const nextPath = parentPath ? `${normalizeMockPath(parentPath)}/${normalizedName}` : normalizedName;
      if (mockRemoteFileStore[serverId]?.[nextPath]) {
        throw new Error("Remote file path already exists.");
      }
      return Promise.resolve(
        createMockOperation(serverId, "directory", nextPath, null, `Created directory ${nextPath}.`),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  },
  createServerFile: (serverId, path, content) => {
    try {
      const normalizedPath = normalizeMockPath(path);
      if (!normalizedPath) {
        throw new Error("Server file path is required.");
      }
      ensureMockDirectoryExists(serverId, mockPathParent(normalizedPath));
      if (mockRemoteFileStore[serverId]?.[normalizedPath]) {
        throw new Error("Remote file path already exists.");
      }
      return Promise.resolve(
        createMockOperation(serverId, "file", normalizedPath, content, `Created file ${normalizedPath}.`),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  },
  updateServerFile: (serverId, path, content) => {
    try {
      const normalizedPath = normalizeMockPath(path);
      const existing = mockRemoteFileStore[serverId]?.[normalizedPath];
      if (!existing || existing.entryType !== "file") {
        throw new Error("Remote file path not found.");
      }
      return Promise.resolve(
        createMockOperation(serverId, "file", normalizedPath, content, `Saved file ${normalizedPath}.`),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  },
  uploadServerFile: async (serverId, targetPath, file) => {
    try {
      ensureMockDirectoryExists(serverId, targetPath);
      const nextPath = targetPath ? `${normalizeMockPath(targetPath)}/${file.name}` : file.name;
      if (mockRemoteFileStore[serverId]?.[nextPath]) {
        throw new Error("Remote file path already exists.");
      }
      const content = await file.text();
      return createMockOperation(serverId, "file", nextPath, content, `Uploaded file ${nextPath}.`);
    } catch (error) {
      return Promise.reject(error);
    }
  },
  deleteServerPath: (serverId, path) => {
    try {
      const normalizedPath = normalizeMockPath(path);
      if (!normalizedPath) {
        throw new Error("Deleting the server root is not allowed.");
      }
      const store = mockRemoteFileStore[serverId] ?? {};
      const existing = store[normalizedPath];
      if (!existing) {
        throw new Error("Remote file path not found.");
      }
      Object.keys(store).forEach((candidate) => {
        if (candidate === normalizedPath || candidate.startsWith(`${normalizedPath}/`)) {
          delete store[candidate];
        }
      });
      return Promise.resolve({
        path: normalizedPath,
        entryType: existing.entryType,
        message: `Deleted ${existing.entryType} ${normalizedPath}.`,
      });
    } catch (error) {
      return Promise.reject(error);
    }
  },
  moveServerPath: (serverId, sourcePath, destinationPath) => {
    try {
      const normalizedSource = normalizeMockPath(sourcePath);
      const normalizedDestination = normalizeMockPath(destinationPath);
      if (!normalizedSource) {
        throw new Error("Moving the server root is not allowed.");
      }
      if (!normalizedDestination) {
        throw new Error("Destination file path is required.");
      }
      if (normalizedSource === normalizedDestination) {
        throw new Error("Source and destination paths must be different.");
      }
      if (normalizedDestination.startsWith(`${normalizedSource}/`)) {
        throw new Error("Cannot move a directory into itself.");
      }

      const store = (mockRemoteFileStore[serverId] ??= {});
      const existing = store[normalizedSource];
      if (!existing) {
        throw new Error("Remote file path not found.");
      }
      ensureMockDirectoryExists(serverId, mockPathParent(normalizedDestination));
      if (store[normalizedDestination]) {
        throw new Error("Remote file path already exists.");
      }

      const replacements: Record<string, MockRemoteStoredFile> = {};
      Object.entries(store).forEach(([path, entry]) => {
        if (path === normalizedSource || path.startsWith(`${normalizedSource}/`)) {
          const suffix = path.slice(normalizedSource.length);
          replacements[`${normalizedDestination}${suffix}`] = {
            entryType: entry.entryType,
            modifiedAtUnixMs: Date.now(),
            content: entry.content,
          };
          delete store[path];
        }
      });

      Object.assign(store, replacements);

      return Promise.resolve({
        path: normalizedDestination,
        entryType: existing.entryType,
        message: `Moved ${existing.entryType} ${normalizedSource} to ${normalizedDestination}.`,
      });
    } catch (error) {
      return Promise.reject(error);
    }
  },
  archiveServerPath: (serverId, sourcePath, destinationPath) => {
    try {
      return Promise.resolve(
        archiveMockRemoteServerPath(serverId, sourcePath, destinationPath),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  },
  extractServerArchive: (serverId, archivePath, destinationPath) => {
    try {
      return Promise.resolve(
        extractMockRemoteServerArchive(serverId, archivePath, destinationPath),
      );
    } catch (error) {
      return Promise.reject(error);
    }
  },
  readServerActivity: (serverId) => {
    try {
      return Promise.resolve(cloneMockRemoteActivity(serverId));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  readServerSchedules: (serverId) => {
    try {
      return Promise.resolve(cloneMockRemoteSchedules(serverId));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  createServerSchedule: (serverId, name, action, cadence, command) => {
    try {
      if (!name.trim()) {
        throw new Error("Schedule name is required.");
      }
      if (!cadence.trim()) {
        throw new Error("Schedule cadence is required.");
      }
      if (action === "command" && !(command ?? "").trim()) {
        throw new Error("Command schedules require a command preview.");
      }
      const entries = (mockRemoteSchedules[serverId] ??= []);
      const nextRecord: LocalServerScheduleRecord = {
        id: `${serverId}-schedule-${entries.length + 1}`,
        name: name.trim(),
        action,
        cadence: cadence.trim(),
        enabled: true,
        actorName: "Sector Alpha Ops",
        nextRunAt: "2026-05-17T12:00:00.000Z",
        lastRunAt: null,
        command: command?.trim() ? command.trim() : null,
      };
      entries.unshift(nextRecord);
      appendMockRemoteActivity(serverId, {
        id: `${serverId}-activity-${(mockRemoteActivity[serverId] ?? []).length + 1}`,
        actorName: "Sector Alpha Ops",
        action: "schedule.create",
        target: nextRecord.name,
        summary: `Created the ${nextRecord.name} schedule.`,
        result: "success",
        occurredAt: "2026-05-16T12:00:00.000Z",
      });
      return Promise.resolve({ ...nextRecord });
    } catch (error) {
      return Promise.reject(error);
    }
  },
  setServerScheduleEnabled: (serverId, scheduleId, enabled) => {
    try {
      const entries = (mockRemoteSchedules[serverId] ??= []);
      const index = entries.findIndex((entry) => entry.id === scheduleId);
      if (index === -1) {
        throw new Error("Schedule was not found.");
      }
      const updated = {
        ...entries[index],
        enabled,
      };
      entries[index] = updated;
      appendMockRemoteActivity(serverId, {
        id: `${serverId}-activity-${(mockRemoteActivity[serverId] ?? []).length + 1}`,
        actorName: "Sector Alpha Ops",
        action: "schedule.toggle",
        target: updated.name,
        summary: `${enabled ? "Enabled" : "Disabled"} the ${updated.name} schedule.`,
        result: "success",
        occurredAt: "2026-05-16T12:00:00.000Z",
      });
      return Promise.resolve({ ...updated });
    } catch (error) {
      return Promise.reject(error);
    }
  },
  deleteServerSchedule: (serverId, scheduleId) => {
    try {
      const entries = (mockRemoteSchedules[serverId] ??= []);
      const index = entries.findIndex((entry) => entry.id === scheduleId);
      if (index === -1) {
        throw new Error("Schedule was not found.");
      }
      const [removed] = entries.splice(index, 1);
      appendMockRemoteActivity(serverId, {
        id: `${serverId}-activity-${(mockRemoteActivity[serverId] ?? []).length + 1}`,
        actorName: "Sector Alpha Ops",
        action: "schedule.delete",
        target: removed.name,
        summary: `Deleted the ${removed.name} schedule.`,
        result: "success",
        occurredAt: "2026-05-16T12:00:00.000Z",
      });
      return Promise.resolve({
        scheduleId: removed.id,
        message: `Deleted schedule ${removed.name}.`,
      });
    } catch (error) {
      return Promise.reject(error);
    }
  },
};
