export type RuntimeBackend = "subprocess" | "docker" | "unknown";

export type RuntimeSurface = "browser" | "tauri";

export type AppMode = "desktop-local" | "web-remote-mock";

export type ServerLocation = "local" | "remote";

export type ServerStatus = "running" | "stopped" | "provisioning" | "error";

export type RemoteNodeStatus = "online" | "degraded" | "offline" | "provisioning";

export type RemoteNode = {
  id: string;
  name: string;
  region: string;
  status: RemoteNodeStatus;
  runtimeBackend: RuntimeBackend;
  serverCount: number;
  capacity: number;
  apiEndpoint: string;
  updatedAt: string;
};

export type SshNode = {
  id: string;
  name: string;
  user: string;
  host: string;
  port: number;
  identityFile: string | null;
  jump: string | null;
  remoteBin: string;
  remoteDataPath: string;
  remoteApiPort: number | null;
};

export type SshNodeServer = {
  nodeId: string;
  serverId: string;
  /** Present when the inventory provider has discovered the canonical game. */
  moduleId?: string | null;
};

export type JobProgressStatus = "queued" | "running" | "completed" | "failed";

export type JobProgressStep =
  | "queued"
  | "preparing"
  | "downloading"
  | "extracting"
  | "applying"
  | "verifying"
  | "completed"
  | "failed";

export type LocalEnvironment = {
  supported: boolean;
  alphagsmInstalled: boolean;
  configAccessible: boolean;
  dockerAvailable: boolean;
  runtimeBackend?: RuntimeBackend;
  issues?: string[];
};

export type AppCapabilities = {
  mode: AppMode;
  runtime: RuntimeSurface;
  localEnabled: boolean;
  remoteEnabled: boolean;
  usesRemoteMocks: boolean;
  localEnvironment: LocalEnvironment;
};

export type ServerSummary = {
  id: string;
  name: string;
  location: ServerLocation;
  status: ServerStatus;
  runtimeBackend: RuntimeBackend;
  map?: string;
  playerCount?: number;
  updatedAt: string;
};

export type JobProgress = {
  status: JobProgressStatus;
  step: JobProgressStep;
  percent?: number;
  message?: string;
  startedAt?: string;
  updatedAt?: string;
  errorDetails?: string;
};

const TERMINAL_JOB_STATUSES: JobProgressStatus[] = ["completed", "failed"];

export function isJobProgressTerminal(progress: JobProgress): boolean {
  return TERMINAL_JOB_STATUSES.includes(progress.status);
}

export function resolveJobProgressPercent(
  progress: JobProgress,
): number | undefined {
  if (typeof progress.percent === "number") {
    return progress.percent;
  }

  if (progress.status === "completed") {
    return 100;
  }

  if (progress.status === "failed") {
    return 0;
  }

  return undefined;
}

export function createUnsupportedLocalEnvironment(): LocalEnvironment {
  return {
    supported: false,
    alphagsmInstalled: false,
    configAccessible: false,
    dockerAvailable: false,
    runtimeBackend: "unknown",
    issues: ["Local AlphaGSM operations are unavailable in hosted web mode."],
  };
}
