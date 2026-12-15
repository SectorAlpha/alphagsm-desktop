import { useSearchParams } from "react-router-dom";
import type { RemoteNode, ServerSummary, SshNode, SshNodeServer } from "../../domain/models";
import type {
  CreateLocalServerResult,
  LocalConfigFile,
  LocalConfigScope,
  LocalConsoleLaunchResult,
  LocalEnvironmentDetails,
  LocalGameModule,
  LocalServerCommandResult,
  LocalServerDetails,
  LocalServerModuleCommandResult,
  LocalServerModuleCommandsPayload,
  LocalServerModState,
  LocalServerSettingsPayload,
} from "../local/api";
import type { LocalEnvironmentState } from "../local/useLocalEnvironment";

export type ScreenshotScenarioName =
  | "local"
  | "local-missing-install"
  | "local-placeholder"
  | "authed-remote"
  | "ssh-fleet";

export type ScreenshotScenario = {
  name: ScreenshotScenarioName;
  label: string;
  actorLabel: string;
  localEnvironmentState: LocalEnvironmentState;
  remoteServers: ServerSummary[];
  configFiles: Record<LocalConfigScope, LocalConfigFile>;
  gameModules: LocalGameModule[];
  serverDetails: Record<string, LocalServerDetails>;
  serverModuleCommands?: Record<string, LocalServerModuleCommandsPayload>;
  serverModState?: Record<string, LocalServerModState>;
  serverSettings?: Record<string, LocalServerSettingsPayload>;
  consoleLaunchResult?: LocalConsoleLaunchResult;
  commandResults?: Partial<Record<string, LocalServerCommandResult>>;
  moduleCommandResults?: Partial<Record<string, LocalServerModuleCommandResult>>;
  createResult?: CreateLocalServerResult;
  remoteNodes?: RemoteNode[];
  sshNodes?: SshNode[];
  sshServersByNode?: Record<string, SshNodeServer[]>;
  sshErrorsByNode?: Record<string, string>;
  sshGameModulesByNode?: Record<string, LocalGameModule[]>;
};

function createNoopRefresh() {
  return Promise.resolve();
}

function createConfigFile(
  scope: LocalConfigScope,
  path: string,
  contents: string,
): LocalConfigFile {
  return {
    scope,
    path,
    exists: true,
    contents,
    readError: null,
  };
}

const localEnvironment: LocalEnvironmentDetails = {
  supported: true,
  alphagsmInstalled: true,
  configAccessible: true,
  dockerAvailable: true,
  runtimeBackend: "docker",
  issues: [],
  alphagsmRoot: "/workspace/AlphaGSM",
  systemConfig: createConfigFile(
    "system",
    "/workspace/AlphaGSM/alphagsm.conf",
    "[runtime]\nbackend=docker\n[core]\nuserconf=/home/operator/.alphagsm\n",
  ),
  userConfig: createConfigFile(
    "user",
    "/home/operator/.alphagsm/alphagsm.conf",
    "[runtime]\nbackend=docker\n[steam]\nusername=sectoralpha-ops\n",
  ),
  serverDataPath: "/home/operator/.alphagsm/conf",
  servers: [
    { id: "tf2-main", path: "/home/operator/.alphagsm/conf/tf2-main.json" },
    { id: "cs2-west", path: "/home/operator/.alphagsm/conf/cs2-west.json" },
  ],
};

const localServerDetails: Record<string, LocalServerDetails> = {
  "tf2-main": {
    id: "tf2-main",
    path: "/home/operator/.alphagsm/conf/tf2-main.json",
    module: "tf2",
    runtimeBackend: "docker",
    runtimeFamily: "steamcmd-linux",
    directory: "/home/operator/.alphagsm/servers/tf2-main",
    executableName: "srcds_run",
    containerName: "alphagsm-tf2-main",
    image: "ghcr.io/sectoralpha/alphagsm-steamcmd-linux-runtime:2026-04",
    networkMode: "bridge",
    stopMode: "exec-console",
    version: "7561",
    primaryPort: 27015,
    queryPort: 27015,
    mounts: [
      {
        source: "/home/operator/.alphagsm/servers/tf2-main",
        target: "/srv/server",
        mode: "rw",
      },
    ],
    ports: [
      { host: 27015, container: 27015, protocol: "udp" },
      { host: 27015, container: 27015, protocol: "tcp" },
    ],
    backupFiles: ["tf", "tf/cfg/server.cfg"],
    backupProfiles: [
      {
        name: "default",
        base: null,
        replaceTargets: false,
        targets: ["tf", "tf/cfg/server.cfg"],
      },
      {
        name: "config-only",
        base: null,
        replaceTargets: true,
        targets: ["tf/cfg/server.cfg"],
      },
    ],
    backupSchedule: [
      { profile: "default", maxAge: 14, ageUnit: "days" },
      { profile: "config-only", maxAge: 30, ageUnit: "days" },
    ],
    modifiedAtUnixMs: 1777600000000,
    consoleSupported: true,
  },
  "cs2-west": {
    id: "cs2-west",
    path: "/home/operator/.alphagsm/conf/cs2-west.json",
    module: "cs2server",
    runtimeBackend: "docker",
    runtimeFamily: "steamcmd-linux",
    directory: "/home/operator/.alphagsm/servers/cs2-west",
    executableName: "game/bin/linuxsteamrt64/cs2",
    containerName: "alphagsm-cs2-west",
    image: "ghcr.io/sectoralpha/alphagsm-steamcmd-linux-runtime:2026-04",
    networkMode: "bridge",
    stopMode: "exec-console",
    version: "1.40.2.3",
    primaryPort: 27016,
    queryPort: 27016,
    mounts: [
      {
        source: "/home/operator/.alphagsm/servers/cs2-west",
        target: "/srv/server",
        mode: "rw",
      },
    ],
    ports: [
      { host: 27016, container: 27016, protocol: "udp" },
      { host: 27016, container: 27016, protocol: "tcp" },
    ],
    backupFiles: ["game/csgo", "game/csgo/cfg/server.cfg"],
    backupProfiles: [
      {
        name: "default",
        base: null,
        replaceTargets: false,
        targets: ["game/csgo", "game/csgo/cfg/server.cfg"],
      },
    ],
    backupSchedule: [{ profile: "default", maxAge: 7, ageUnit: "days" }],
    modifiedAtUnixMs: 1777603600000,
    consoleSupported: true,
  },
};

const remoteServerDetails: Record<string, LocalServerDetails> = {
  "remote-cs2-west-01": {
    id: "remote-cs2-west-01",
    path: "sector-alpha://nodes/west-01/servers/remote-cs2-west-01",
    module: "cs2server",
    runtimeBackend: "docker",
    runtimeFamily: "steamcmd-linux",
    directory: "/srv/remote-cs2-west-01",
    executableName: "game/bin/linuxsteamrt64/cs2",
    containerName: "alphagsm-remote-cs2-west-01",
    image: "ghcr.io/sectoralpha/alphagsm-steamcmd-linux-runtime:2026-04",
    networkMode: "overlay",
    stopMode: "exec-console",
    version: "1.40.2.3",
    primaryPort: 27015,
    queryPort: 27015,
    mounts: [],
    ports: [
      { host: 27015, container: 27015, protocol: "udp" },
      { host: 27015, container: 27015, protocol: "tcp" },
    ],
    backupFiles: [],
    backupProfiles: [],
    backupSchedule: [],
    modifiedAtUnixMs: 1777607200000,
    consoleSupported: false,
  },
  "remote-tf2-east-02": {
    id: "remote-tf2-east-02",
    path: "sector-alpha://nodes/east-02/servers/remote-tf2-east-02",
    module: "tf2",
    runtimeBackend: "docker",
    runtimeFamily: "steamcmd-linux",
    directory: "/srv/remote-tf2-east-02",
    executableName: "srcds_run",
    containerName: "alphagsm-remote-tf2-east-02",
    image: "ghcr.io/sectoralpha/alphagsm-steamcmd-linux-runtime:2026-04",
    networkMode: "overlay",
    stopMode: "exec-console",
    version: "7561",
    primaryPort: 27018,
    queryPort: 27018,
    mounts: [],
    ports: [
      { host: 27018, container: 27018, protocol: "udp" },
      { host: 27018, container: 27018, protocol: "tcp" },
    ],
    backupFiles: [],
    backupProfiles: [],
    backupSchedule: [],
    modifiedAtUnixMs: 1777610800000,
    consoleSupported: false,
  },
};

const remoteNodes: RemoteNode[] = [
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
    name: "EU West Expansion",
    region: "eu-west-1",
    status: "online",
    runtimeBackend: "docker",
    serverCount: 0,
    capacity: 6,
    apiEndpoint: "https://nodes.sector-alpha.net/eu-03",
    updatedAt: "2026-05-04T08:45:00.000Z",
  },
];

const remoteServers: ServerSummary[] = [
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

const remoteEnvironment: LocalEnvironmentDetails = {
  supported: false,
  alphagsmInstalled: false,
  configAccessible: false,
  dockerAvailable: false,
  runtimeBackend: "unknown",
  issues: ["Local AlphaGSM operations are unavailable in hosted web mode."],
  alphagsmRoot: null,
  systemConfig: createConfigFile("system", "", ""),
  userConfig: createConfigFile("user", "", ""),
  serverDataPath: "",
  servers: [],
};

const localMissingInstallEnvironment: LocalEnvironmentDetails = {
  supported: true,
  alphagsmInstalled: false,
  configAccessible: false,
  dockerAvailable: false,
  runtimeBackend: "unknown",
  issues: [
    "AlphaGSM installation could not be discovered from the local environment.",
    "No AlphaGSM config file was found at the resolved system or user defaults.",
    "Server datastore directory not found at /home/operator/.alphagsm/conf.",
  ],
  alphagsmRoot: null,
  systemConfig: createConfigFile("system", "", ""),
  userConfig: createConfigFile("user", "/home/operator/.alphagsm/alphagsm.conf", ""),
  serverDataPath: "/home/operator/.alphagsm/conf",
  servers: [],
};

const localPlaceholderEnvironment: LocalEnvironmentDetails = {
  ...localEnvironment,
  servers: [{ id: "ops-sandbox", path: "/home/operator/.alphagsm/conf/ops-sandbox.json" }],
};

const localGameModules: LocalGameModule[] = [
  {
    id: "tf2",
    displayName: "Team Fortress 2",
    namespace: null,
    aliases: ["teamfortress2", "tf"],
    supported: true,
    disabledReason: null,
  },
  {
    id: "cs2server",
    displayName: "Counter-Strike 2",
    namespace: null,
    aliases: ["cs2"],
    supported: true,
    disabledReason: null,
  },
  {
    id: "minecraft.vanilla",
    displayName: "Minecraft / Vanilla",
    namespace: "minecraft",
    aliases: ["mc", "vanilla"],
    supported: true,
    disabledReason: null,
  },
  {
    id: "minecraft.fabric",
    displayName: "Minecraft / Fabric",
    namespace: "minecraft",
    aliases: ["fabric"],
    supported: true,
    disabledReason: null,
  },
  {
    id: "ark.ascended",
    displayName: "Ark / Ascended",
    namespace: "ark",
    aliases: [],
    supported: false,
    disabledReason: "Requires a newer runtime image than the current desktop package provides.",
  },
];

const localPlaceholderServerDetails: Record<string, LocalServerDetails> = {
  "ops-sandbox": {
    id: "ops-sandbox",
    path: "/home/operator/.alphagsm/conf/ops-sandbox.json",
    module: "ops.placeholder",
    runtimeBackend: "subprocess",
    runtimeFamily: "generic-linux",
    directory: "/home/operator/.alphagsm/servers/ops-sandbox",
    executableName: "sandbox-server",
    containerName: "",
    image: "/home/operator/.alphagsm/servers/ops-sandbox/bin/server",
    networkMode: "host",
    stopMode: "signal",
    version: "dev-build",
    primaryPort: 28015,
    queryPort: 28016,
    mounts: [],
    ports: [
      { host: 28015, container: 28015, protocol: "udp" },
      { host: 28016, container: 28016, protocol: "tcp" },
    ],
    backupFiles: [],
    backupProfiles: [],
    backupSchedule: [],
    modifiedAtUnixMs: 1777605400000,
    consoleSupported: true,
  },
};

const localPlaceholderServerSettings: Record<string, LocalServerSettingsPayload> = {
  "ops-sandbox": {
    serverId: "ops-sandbox",
    moduleId: "ops.placeholder",
    settings: [],
  },
};

const localPlaceholderServerModuleCommands: Record<string, LocalServerModuleCommandsPayload> = {
  "ops-sandbox": {
    serverId: "ops-sandbox",
    moduleId: "ops.placeholder",
    commands: [],
  },
};

const localPlaceholderServerModState: Record<string, LocalServerModState> = {
  "ops-sandbox": {
    serverId: "ops-sandbox",
    moduleId: "ops.placeholder",
    supportsMod: false,
    enabled: false,
    autoapply: false,
    desired: {
      curated: [],
      url: [],
      gamebanana: [],
      moddb: [],
      workshop: [],
    },
    installed: [],
    lastApply: null,
    errors: [],
  },
};

const localServerSettings: Record<string, LocalServerSettingsPayload> = {
  "tf2-main": {
    serverId: "tf2-main",
    moduleId: "tf2",
    settings: [
      {
        canonicalKey: "hostname",
        storageKey: "hostname",
        description: "Server name shown to players.",
        valueType: "string",
        applyTo: ["datastore"],
        aliases: ["servername", "name"],
        secret: false,
        examples: ["Sector Alpha TF2"],
        hasValue: true,
        currentValue: "Sector Alpha TF2",
        displayValue: "Sector Alpha TF2",
      },
      {
        canonicalKey: "map",
        storageKey: "map",
        description: "Initial map loaded at startup.",
        valueType: "string",
        applyTo: ["datastore"],
        aliases: ["startmap"],
        secret: false,
        examples: ["cp_badlands"],
        hasValue: true,
        currentValue: "pl_upward",
        displayValue: "pl_upward",
      },
      {
        canonicalKey: "maxplayers",
        storageKey: "maxplayers",
        description: "Maximum connected players.",
        valueType: "int",
        applyTo: ["datastore"],
        aliases: [],
        secret: false,
        examples: ["24"],
        hasValue: true,
        currentValue: 24,
        displayValue: "24",
      },
      {
        canonicalKey: "rconpassword",
        storageKey: "rconpassword",
        description: "RCON password for administrative access.",
        valueType: "string",
        applyTo: ["datastore"],
        aliases: ["rconpass"],
        secret: true,
        examples: [],
        hasValue: true,
        currentValue: "super-secret-demo",
        displayValue: "super-secret-demo",
      },
    ],
  },
};
const localServerModuleCommands: Record<string, LocalServerModuleCommandsPayload> = {
  "tf2-main": {
    serverId: "tf2-main",
    moduleId: "tf2",
    commands: [
      {
        name: "mod",
        description: "Manage server-side mods through AlphaGSM.",
        requiredArguments: [
          {
            name: "ACTION",
            description: "mod action",
            required: true,
          },
        ],
        optionalArguments: [
          {
            name: "SOURCE",
            description: "manifest/curated, url, gamebanana, moddb, or workshop",
            required: false,
          },
          {
            name: "IDENTIFIER",
            description: "source identifier",
            required: false,
          },
          {
            name: "EXTRA",
            description: "optional channel or filename override",
            required: false,
          },
        ],
      },
    ],
  },
};

const localServerModState: Record<string, LocalServerModState> = {
  "tf2-main": {
    serverId: "tf2-main",
    moduleId: "tf2",
    supportsMod: true,
    enabled: true,
    autoapply: true,
    desired: {
      curated: [
        {
          requested_id: "sourcemod",
          resolved_id: "sourcemod.stable",
          channel: "stable",
        },
      ],
      url: [
        {
          requested_id: "https://mods.sector-alpha.net/tf2/admin-tools.zip",
          resolved_id: "url.e4f3c2.admin-tools.zip",
          filename: "admin-tools.zip",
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
        resolved_id: "sourcemod.stable",
        installed_files: ["tf/addons/sourcemod/bin/sourcemod_mm_i486.so"],
      },
      {
        source_type: "url",
        resolved_id: "url.e4f3c2.admin-tools.zip",
        installed_files: ["tf/addons/admin-tools/admin-tools.smx"],
      },
    ],
    lastApply: "success",
    errors: [],
  },
};

const sshPreviewNodes: SshNode[] = [
  { id: "ssh-west", name: "West SSH Machine", host: "west.ssh.example", user: "operator", port: 22, identityFile: null, jump: null, remoteBin: "alphagsm", remoteDataPath: "/home/operator/.alphagsm/conf", remoteApiPort: null },
  { id: "ssh-east", name: "East SSH Machine", host: "east.ssh.example", user: "operator", port: 22, identityFile: null, jump: null, remoteBin: "alphagsm", remoteDataPath: "/home/operator/.alphagsm/conf", remoteApiPort: null },
  { id: "ssh-offline", name: "Pending SSH Machine", host: "pending.ssh.example", user: "operator", port: 22, identityFile: null, jump: null, remoteBin: "alphagsm", remoteDataPath: "/home/operator/.alphagsm/conf", remoteApiPort: null },
];

const screenshotScenarios: Record<ScreenshotScenarioName, ScreenshotScenario> = {
  "ssh-fleet": {
    name: "ssh-fleet",
    label: "Mixed local, controller and SSH fleet preview",
    actorLabel: "Preview operator session",
    localEnvironmentState: { status: "ready", environment: localEnvironment, error: null, refresh: createNoopRefresh },
    remoteServers,
    remoteNodes,
    configFiles: { user: localEnvironment.userConfig, system: localEnvironment.systemConfig },
    gameModules: localGameModules,
    serverDetails: localServerDetails,
    serverModuleCommands: localServerModuleCommands,
    serverModState: localServerModState,
    serverSettings: localServerSettings,
    commandResults: {},
    sshNodes: sshPreviewNodes,
    sshServersByNode: {
      "ssh-west": [{ nodeId: "ssh-west", serverId: "tf2-main", moduleId: "tf2" }],
      "ssh-east": [{ nodeId: "ssh-east", serverId: "tf2-main", moduleId: "tf2" }],
    },
    sshErrorsByNode: { "ssh-offline": "Host key for pending.ssh.example is not trusted yet. Review the fingerprint in Nodes before trusting this machine." },
    sshGameModulesByNode: { "ssh-west": localGameModules, "ssh-east": localGameModules },
  },
  local: {
    name: "local",
    label: "Local desktop bridge",
    actorLabel: "Local operator session",
    localEnvironmentState: {
      status: "ready",
      environment: localEnvironment,
      error: null,
      refresh: createNoopRefresh,
    },
    remoteServers: [],
    configFiles: {
      user: localEnvironment.userConfig,
      system: localEnvironment.systemConfig,
    },
    gameModules: localGameModules,
    serverDetails: localServerDetails,
    serverModuleCommands: localServerModuleCommands,
    serverModState: localServerModState,
    serverSettings: localServerSettings,
    consoleLaunchResult: {
      launched: true,
      terminal: "desktop-client-console",
      commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main connect",
      sessionId: "scenario-tf2-main-console",
    },
    commandResults: {
      status: {
        command: "status",
        commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main status",
        success: true,
        exitCode: 0,
        stdout: "Server is running as docker container\n",
        stderr: "",
      },
      logs: {
        command: "logs",
        commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main logs -n 50",
        success: true,
        exitCode: 0,
        stdout: "L 05/01/2026 - 09:18:43: Server heartbeat stable\nL 05/01/2026 - 09:18:44: Players: 12 humans, 2 bots\n",
        stderr: "",
      },
    },
    remoteNodes: [],
  },
  "local-missing-install": {
    name: "local-missing-install",
    label: "Local desktop bootstrap",
    actorLabel: "Local operator bootstrap session",
    localEnvironmentState: {
      status: "ready",
      environment: localMissingInstallEnvironment,
      error: null,
      refresh: createNoopRefresh,
    },
    remoteServers: [],
    configFiles: {
      user: localMissingInstallEnvironment.userConfig,
      system: localMissingInstallEnvironment.systemConfig,
    },
    gameModules: [],
    serverDetails: {},
    serverModuleCommands: {},
    serverModState: {},
    serverSettings: {},
    commandResults: {},
    remoteNodes: [],
  },
  "local-placeholder": {
    name: "local-placeholder",
    label: "Local placeholder visual sample",
    actorLabel: "Local operator placeholder review",
    localEnvironmentState: {
      status: "ready",
      environment: localPlaceholderEnvironment,
      error: null,
      refresh: createNoopRefresh,
    },
    remoteServers: [],
    configFiles: {
      user: localPlaceholderEnvironment.userConfig,
      system: localPlaceholderEnvironment.systemConfig,
    },
    gameModules: localGameModules,
    serverDetails: localPlaceholderServerDetails,
    serverModuleCommands: localPlaceholderServerModuleCommands,
    serverModState: localPlaceholderServerModState,
    serverSettings: localPlaceholderServerSettings,
    commandResults: {},
    remoteNodes: [],
  },
  "authed-remote": {
    name: "authed-remote",
    label: "Authenticated Sector Alpha remote mock",
    actorLabel: "Signed in as Sector Alpha operator",
    localEnvironmentState: {
      status: "ready",
      environment: remoteEnvironment,
      error: null,
      refresh: createNoopRefresh,
    },
    remoteServers,
    configFiles: {
      user: createConfigFile("user", "", ""),
      system: createConfigFile("system", "", ""),
    },
    gameModules: [],
    serverDetails: remoteServerDetails,
    serverModuleCommands: {},
    serverModState: {},
    serverSettings: {},
    commandResults: {},
    remoteNodes,
  },
};

export function useScreenshotScenario(): ScreenshotScenario | null {
  const [searchParams] = useSearchParams();
  const scenarioName = searchParams.get("scenario");

  if (
    scenarioName === "local" ||
    scenarioName === "local-missing-install" ||
    scenarioName === "local-placeholder" ||
    scenarioName === "authed-remote" ||
    scenarioName === "ssh-fleet"
  ) {
    return screenshotScenarios[scenarioName];
  }

  return null;
}
