import type { SshFailureDetails, SshFailureKind } from "../nodes/sshFailure";
import { invoke } from "@tauri-apps/api/core";
import type { RuntimeBackend } from "../../domain/models";
import { isTauriRuntime } from "../../platform/runtime";

export type LocalConfigScope = "system" | "user";
export type LocalRuntimeBackend = RuntimeBackend;

export type LocalConfigFile = {
  scope: LocalConfigScope;
  path: string;
  exists: boolean;
  contents: string;
  readError: string | null;
  /** File modified time in milliseconds since the Unix epoch, when the bridge could read it. */
  modifiedMs?: number | null;
};

export type WriteConfigResult = {
  file: LocalConfigFile;
  /** Problems found in the saved contents. The file is still written. */
  warnings: string[];
};

export type LocalServerEntry = {
  id: string;
  path: string;
  module?: string | null;
  /** The definition file exists but can't be read or parsed. */
  corrupt?: boolean;
};

export type LocalGameModule = {
  id: string;
  displayName: string;
  namespace: string | null;
  aliases: string[];
  supported: boolean;
  disabledReason: string | null;
};

export type SetupCheck = {
  id: "host" | "runtime" | "backend" | "storage" | "catalog" | "game";
  state: "ready" | "needsInstall" | "needsUser" | "unavailable";
  action?: "prepareRuntime" | "openBackendInstaller" | "startBackend"
    | "chooseLocation" | "reviewGameRequirement" | "checkAgain";
  message: string;
};

export type LocalSetupReport = {
  moduleId: string | null;
  checks: SetupCheck[];
  toolsUpdateAvailable?: boolean;
};

export type CreateLocalServerResult = {
  serverId: string;
  moduleId: string;
  setupRequested: boolean;
  success: boolean;
  exitCode: number | null;
  commandPreview: string;
  stdout: string;
  stderr: string;
};

export type LocalServerSetting = {
  canonicalKey: string;
  storageKey: string;
  description: string;
  valueType: string;
  applyTo: string[];
  aliases: string[];
  secret: boolean;
  examples: string[];
  hasValue: boolean;
  currentValue: unknown;
  displayValue: string;
};

export type LocalServerSettingsPayload = {
  serverId: string;
  moduleId: string;
  settings: LocalServerSetting[];
};

export type LocalServerSettingUpdateResult = {
  serverId: string;
  canonicalKey: string;
  storageKey: string;
  success: boolean;
  currentValue: unknown;
  displayValue: string;
};

export type LocalServerModuleCommandArgument = {
  name: string;
  description: string;
  required: boolean;
};

export type LocalServerModuleCommand = {
  name: string;
  description: string;
  requiredArguments: LocalServerModuleCommandArgument[];
  optionalArguments: LocalServerModuleCommandArgument[];
};

export type LocalServerModuleCommandsPayload = {
  serverId: string;
  moduleId: string;
  commands: LocalServerModuleCommand[];
};

export type LocalServerModuleCommandResult = {
  serverId: string;
  command: string;
  args: string[];
  success: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type LocalServerModState = {
  serverId: string;
  moduleId: string;
  supportsMod: boolean;
  enabled: boolean;
  autoapply: boolean;
  desired: unknown;
  installed: unknown;
  lastApply: string | null;
  errors: string[];
};

export type LocalServerPort = {
  host: number | null;
  container: number | null;
  protocol: string | null;
};

export type LocalServerMount = {
  source: string | null;
  target: string | null;
  mode: string | null;
};

export type LocalServerFileEntry = {
  name: string;
  path: string;
  entryType: "file" | "directory";
  sizeBytes: number | null;
  modifiedAtUnixMs: number | null;
};

export type LocalServerFileListing = {
  rootPath: string;
  currentPath: string;
  parentPath: string | null;
  entries: LocalServerFileEntry[];
};

export type LocalServerFileContent = {
  name: string;
  path: string;
  content: string | null;
  editable: boolean;
  sizeBytes: number;
  modifiedAtUnixMs: number | null;
};

export type LocalServerFileOperationResult = {
  path: string;
  entryType: "file" | "directory";
  message: string;
};

export type LocalServerBackupProfile = {
  name: string;
  base: string | null;
  replaceTargets: boolean;
  targets: string[];
};

export type LocalServerBackupScheduleEntry = {
  profile: string;
  maxAge: number;
  ageUnit: string;
};

export type LocalServerActivityRecord = {
  id: string;
  actorName: string;
  action: string;
  target: string;
  summary: string;
  result: "success" | "failed" | "info";
  occurredAt: string;
};

export type LocalServerScheduleAction = "restart" | "backup" | "update" | "command";

export type LocalServerScheduleRecord = {
  id: string;
  name: string;
  action: LocalServerScheduleAction;
  cadence: string;
  enabled: boolean;
  actorName: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  command: string | null;
};

export type LocalServerScheduleMutationResult = {
  scheduleId: string;
  message: string;
};

export type LocalServerDetails = {
  id: string;
  path: string;
  module: string | null;
  runtimeBackend: LocalRuntimeBackend;
  runtimeFamily: string | null;
  directory: string | null;
  executableName: string | null;
  containerName: string | null;
  image: string | null;
  networkMode: string | null;
  stopMode: string | null;
  version: string | null;
  primaryPort: number | null;
  queryPort: number | null;
  mounts: LocalServerMount[];
  ports: LocalServerPort[];
  backupFiles: string[];
  backupProfiles: LocalServerBackupProfile[];
  backupSchedule: LocalServerBackupScheduleEntry[];
  modifiedAtUnixMs: number | null;
  consoleSupported: boolean;
};

export type LocalConsoleLaunchResult = {
  launched: boolean;
  terminal: string;
  commandPreview: string;
  sessionId: string;
};

export type LocalConsoleOutputEvent = {
  sessionId: string;
  chunk: string;
};

export type LocalConsoleExitEvent = {
  sessionId: string;
  exitCode: number | null;
};

export type MirroredServerCommandName =
  | "start"
  | "stop"
  | "restart"
  | "status"
  | "info"
  | "logs"
  | "doctor"
  | "send";

export type LocalServerCommandResult = {
  command: MirroredServerCommandName;
  commandPreview: string;
  success: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
};

export type LocalEnvironmentDetails = {
  supported: boolean;
  alphagsmInstalled: boolean;
  configAccessible: boolean;
  dockerAvailable: boolean;
  runtimeBackend: LocalRuntimeBackend;
  issues: string[];
  alphagsmRoot: string | null;
  systemConfig: LocalConfigFile;
  userConfig: LocalConfigFile;
  serverDataPath: string;
  servers: LocalServerEntry[];
};

export type InstallLocalAlphaGsmResult = {
  success: boolean;
  sourceRoot: string;
  installRoot: string;
  systemConfigPath: string;
  commandPreview: string;
  stdout: string;
  stderr: string;
};

const DESKTOP_ONLY_DISCOVERY_MESSAGE =
  "Local AlphaGSM discovery is only available in the desktop app.";
const DESKTOP_ONLY_CONFIG_MESSAGE =
  "Local AlphaGSM config access is only available in the desktop app.";
const DESKTOP_ONLY_SERVER_MESSAGE =
  "Local AlphaGSM server details are only available in the desktop app.";

function createEmptyConfig(scope: LocalConfigScope): LocalConfigFile {
  return {
    scope,
    path: "",
    exists: false,
    contents: "",
    readError: null,
  };
}

function createUnsupportedEnvironment(): LocalEnvironmentDetails {
  return {
    supported: false,
    alphagsmInstalled: false,
    configAccessible: false,
    dockerAvailable: false,
    runtimeBackend: "unknown",
    issues: [DESKTOP_ONLY_DISCOVERY_MESSAGE],
    alphagsmRoot: null,
    systemConfig: createEmptyConfig("system"),
    userConfig: createEmptyConfig("user"),
    serverDataPath: "",
    servers: [],
  };
}

function assertDesktopRuntime() {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_CONFIG_MESSAGE);
  }
}

/** `refresh` re-runs the health probes instead of reusing a recent result. */
export async function discoverLocalEnvironment(refresh = false): Promise<LocalEnvironmentDetails> {
  if (!isTauriRuntime()) {
    return createUnsupportedEnvironment();
  }

  return refresh
    ? invoke<LocalEnvironmentDetails>("discover_local_environment", { refresh })
    : invoke<LocalEnvironmentDetails>("discover_local_environment");
}

export async function inspectLocalSetup(moduleId?: string): Promise<LocalSetupReport> {
  if (!isTauriRuntime()) {
    return {
      moduleId: moduleId ?? null,
      checks: [{ id: "host", state: "unavailable", message: DESKTOP_ONLY_DISCOVERY_MESSAGE }],
    };
  }
  return invoke<LocalSetupReport>("inspect_local_setup", { moduleId: moduleId ?? null });
}

export async function installLocalAlphaGsm(): Promise<InstallLocalAlphaGsmResult> {
  assertDesktopRuntime();
  return invoke<InstallLocalAlphaGsmResult>("install_local_alphagsm_command");
}

export async function readLocalConfig(
  scope: LocalConfigScope,
): Promise<LocalConfigFile> {
  assertDesktopRuntime();
  return invoke<LocalConfigFile>("read_local_config", { scope });
}

export async function writeLocalConfig(
  scope: LocalConfigScope,
  contents: string,
  expectedModifiedMs: number | null = null,
): Promise<WriteConfigResult> {
  assertDesktopRuntime();
  return invoke<WriteConfigResult>("write_local_config", {
    scope,
    contents,
    expectedModifiedMs,
  });
}

export async function readLocalServerDetails(
  path: string,
): Promise<LocalServerDetails> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerDetails>("read_local_server_details", { path });
}

export async function readLocalServerFiles(
  rootPath: string,
  relativePath?: string,
): Promise<LocalServerFileListing> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileListing>("read_local_server_files", {
    rootPath,
    relativePath,
  });
}

export async function readLocalServerFileContent(
  rootPath: string,
  relativePath: string,
): Promise<LocalServerFileContent> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileContent>("read_local_server_file_content", {
    rootPath,
    relativePath,
  });
}

export async function createLocalServerDirectory(
  rootPath: string,
  parentPath: string | null,
  name: string,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("create_local_server_directory", {
    rootPath,
    parentPath,
    name,
  });
}

export async function createLocalServerFile(
  rootPath: string,
  relativePath: string,
  content: string,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("create_local_server_file", {
    rootPath,
    relativePath,
    content,
  });
}

export async function updateLocalServerFile(
  rootPath: string,
  relativePath: string,
  content: string,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("update_local_server_file", {
    rootPath,
    relativePath,
    content,
  });
}

export async function uploadLocalServerFile(
  rootPath: string,
  targetPath: string | null,
  fileName: string,
  content: string,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("upload_local_server_file", {
    rootPath,
    targetPath,
    fileName,
    content,
  });
}

export async function deleteLocalServerPath(
  rootPath: string,
  relativePath: string,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("delete_local_server_path", {
    rootPath,
    relativePath,
  });
}

export async function moveLocalServerPath(
  rootPath: string,
  sourcePath: string,
  destinationPath: string,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("move_local_server_path", {
    rootPath,
    sourcePath,
    destinationPath,
  });
}

export async function readLocalServerActivity(
  serverId: string,
): Promise<LocalServerActivityRecord[]> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerActivityRecord[]>("read_local_server_activity", {
    serverId,
  });
}

export async function readLocalServerSchedules(
  serverId: string,
): Promise<LocalServerScheduleRecord[]> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerScheduleRecord[]>("read_local_server_schedules", {
    serverId,
  });
}

export async function createLocalServerSchedule(
  serverId: string,
  name: string,
  action: LocalServerScheduleAction,
  cadence: string,
  command?: string | null,
): Promise<LocalServerScheduleRecord> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerScheduleRecord>("create_local_server_schedule", {
    serverId,
    name,
    action,
    cadence,
    command,
  });
}

export async function setLocalServerScheduleEnabled(
  serverId: string,
  scheduleId: string,
  enabled: boolean,
): Promise<LocalServerScheduleRecord> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerScheduleRecord>("set_local_server_schedule_enabled", {
    serverId,
    scheduleId,
    enabled,
  });
}

export async function deleteLocalServerSchedule(
  serverId: string,
  scheduleId: string,
): Promise<LocalServerScheduleMutationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerScheduleMutationResult>("delete_local_server_schedule", {
    serverId,
    scheduleId,
  });
}

export async function archiveLocalServerPath(
  rootPath: string,
  sourcePath: string,
  destinationPath: string,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("archive_local_server_path", {
    rootPath,
    sourcePath,
    destinationPath,
  });
}

export async function extractLocalServerArchive(
  rootPath: string,
  archivePath: string,
  destinationPath?: string | null,
): Promise<LocalServerFileOperationResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerFileOperationResult>("extract_local_server_archive", {
    rootPath,
    archivePath,
    destinationPath,
  });
}

export async function connectLocalServerConsole(
  serverId: string,
): Promise<LocalConsoleLaunchResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalConsoleLaunchResult>("connect_local_server_console", {
    serverId,
  });
}

/**
 * Tells the desktop bridge the console listeners are registered. Output and exit that
 * arrived since connecting are delivered only after this, so none of it is lost.
 */
export async function markLocalServerConsoleReady(sessionId: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  await invoke("local_server_console_ready", {
    sessionId,
  });
}

export async function sendLocalServerConsoleInput(
  sessionId: string,
  input: string,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  await invoke("send_local_server_console_input", {
    sessionId,
    input,
  });
}

export async function resizeLocalServerConsoleSession(
  sessionId: string,
  cols: number,
  rows: number,
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  await invoke("resize_local_server_console_session", {
    sessionId,
    cols,
    rows,
  });
}

export async function closeLocalServerConsoleSession(sessionId: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  await invoke("close_local_server_console_session", {
    sessionId,
  });
}

export async function listLocalGameModules(): Promise<LocalGameModule[]> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalGameModule[]>("list_local_game_modules_command");
}

export async function createLocalServer(
  serverId: string,
  moduleId: string,
  runSetup: boolean,
  installDirectory?: string,
): Promise<CreateLocalServerResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<CreateLocalServerResult>("create_local_server_command", {
    serverId,
    moduleId,
    runSetup,
    ...(installDirectory !== undefined ? { installDirectory } : {}),
  });
}

export async function readLocalServerSettings(
  serverId: string,
): Promise<LocalServerSettingsPayload> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerSettingsPayload>("read_local_server_settings_command", {
    serverId,
  });
}

export async function writeLocalServerSetting(
  serverId: string,
  key: string,
  value: string,
): Promise<LocalServerSettingUpdateResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerSettingUpdateResult>("write_local_server_setting_command", {
    serverId,
    key,
    value,
  });
}

export async function readLocalServerModuleCommands(
  serverId: string,
): Promise<LocalServerModuleCommandsPayload> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerModuleCommandsPayload>(
    "read_local_server_module_commands_command",
    { serverId },
  );
}

export async function runLocalServerModuleCommand(
  serverId: string,
  command: string,
  args: string[],
): Promise<LocalServerModuleCommandResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerModuleCommandResult>("run_local_server_module_command_command", {
    serverId,
    command,
    args,
  });
}

export async function readLocalServerModState(
  serverId: string,
): Promise<LocalServerModState> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerModState>("read_local_server_mod_state_command", {
    serverId,
  });
}

export async function removeLocalServerDesiredMod(
  serverId: string,
  source: string,
  index: number,
): Promise<LocalServerModState> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerModState>("remove_local_server_desired_mod_command", {
    serverId,
    source,
    index,
  });
}

export async function runLocalServerCommand(
  serverId: string,
  command: MirroredServerCommandName,
  options?: {
    input?: string;
    lines?: number;
  },
): Promise<LocalServerCommandResult> {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SERVER_MESSAGE);
  }

  return invoke<LocalServerCommandResult>("run_local_server_command", {
    serverId,
    command,
    input: options?.input,
    lines: options?.lines,
  });
}

// ---------------------------------------------------------------------------
// Streaming job events
// ---------------------------------------------------------------------------

export const JOB_LINE_EVENT = "job:line" as const;
export const JOB_FINISH_EVENT = "job:finish" as const;

export type JobLineEvent = {
  jobId: string;
  line: string;
  stream: "stdout" | "stderr";
  /** A redrawn progress line: the next one from the same stream replaces it. */
  replace?: boolean;
};

export type JobFinishEvent = {
  jobId: string;
  exitCode: number | null;
  /** The user cancelled this job; it is not a failure. */
  cancelled?: boolean;
  /** A classified SSH failure; only SSH jobs send it. */
  failure?: { kind: SshFailureKind; message: string } & SshFailureDetails;
};

/**
 * Stop a running local job. Start and restart are refused, because stopping
 * them part-way could stop the game server they launched.
 */
export async function cancelLocalJob(jobId: string): Promise<void> {
  assertDesktopRuntime();
  await invoke<void>("cancel_local_job", { jobId });
}

/**
 * Start a server command as a streaming job.
 * Returns the jobId immediately. Output arrives as `job:line` / `job:finish` Tauri events.
 */
export async function runLocalServerJobStreaming(
  jobId: string,
  serverId: string,
  command: string,
  archive?: string,
): Promise<string> {
  assertDesktopRuntime();
  return invoke<string>("run_local_server_job_streaming", { jobId, serverId, command, ...(archive === undefined ? {} : { archive }) });
}

/**
 * Start a server create (+optional setup) as a streaming job.
 * Returns the jobId immediately. Output arrives as `job:line` / `job:finish` Tauri events.
 */
export async function createLocalServerStreaming(
  jobId: string,
  serverId: string,
  moduleId: string,
  runSetup: boolean,
  eulaAccepted?: boolean,
  setupValues?: import("../setup/gameRequirementsApi").GameSetupValues,
  installDirectory?: string,
): Promise<string> {
  assertDesktopRuntime();
  return invoke<string>("create_local_server_streaming", {
    jobId,
    serverId,
    moduleId,
    runSetup,
    ...(eulaAccepted !== undefined ? { eulaAccepted } : {}),
    ...(setupValues !== undefined ? { setupValues } : {}),
    ...(installDirectory !== undefined ? { installDirectory } : {}),
  });
}

export function listLocalServerBackupArchives(serverId: string): Promise<string[]> {
  assertDesktopRuntime();
  return invoke("list_local_server_backup_archives", { serverId });
}
