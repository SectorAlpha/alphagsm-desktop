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
import type { SshHostKeyChange } from "../nodes/sshNodes";
import type { SshFailureKind } from "../nodes/sshFailure";

export type ScreenshotScenarioName =
  | "local"
  | "local-missing-install"
  | "local-placeholder"
  | "authed-remote"
  | "ssh-fleet"
  | "ssh-unreachable";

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
  /** Classified failures. When present, the Nodes page previews the full failure cards. */
  sshFailureKindsByNode?: Record<string, SshFailureKind>;
  /** What a host key scan would have read, for the machines that offer Trust or Replace. */
  sshHostKeyScansByNode?: Record<string, { line?: string; fingerprint?: string; change?: SshHostKeyChange }>;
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

/** One machine per SSH failure kind. Messages mirror `user_message()` in ssh_failure.rs. */
const sshUnreachableCases: [SshFailureKind, name: string, host: string, jump: string | null, message: string][] = [
  ["host-key-unknown", "New machine", "new.example.com", null,
    "new.example.com's host key isn't trusted yet. Review its fingerprint to trust it."],
  ["host-key-changed", "Rebuilt machine", "rebuilt.example.com", null,
    "rebuilt.example.com's host key has changed since you trusted it. This can mean the server was rebuilt — or that someone is intercepting the connection. Don't continue unless you expected this."],
  ["jump-host-key", "Behind a new jump host", "192.0.2.40", "operator@jump.example.com",
    "The jump host jump.example.com's host key isn't trusted yet. Add jump.example.com as a machine and review its fingerprint first."],
  ["jump-host-key-changed", "Behind a rebuilt jump host", "192.0.2.41", "operator@bastion.example.com",
    "The jump host bastion.example.com's host key has changed since you trusted it. This can mean the server was rebuilt — or that someone is intercepting the connection. Don't continue unless you expected this."],
  ["auth-rejected", "Key rejected", "locked.example.com", null,
    "locked.example.com rejected the SSH key for operator. Check the key or user in this machine's connection settings."],
  ["dns-failed", "Unknown address", "typo.example.com", null,
    "Can't find typo.example.com. Check the address."],
  ["refused", "SSH not running", "192.0.2.10", null,
    "192.0.2.10 refused the connection on port 22. Is SSH running there?"],
  ["unreachable", "No route", "192.0.2.20", null,
    "192.0.2.20 can't be reached from this computer (network unreachable)."],
  ["timed-out", "Not answering", "192.0.2.30", null,
    "192.0.2.30 didn't respond in time. It may be offline or blocked by a firewall."],
  ["connection-lost", "Dropped connection", "flaky.example.com", null,
    "The connection to flaky.example.com was lost."],
  ["still-running", "Slow command", "busy.example.com", null,
    "start on busy.example.com didn't finish within 900 s. It may still be running there — check its status before trying again."],
  ["client-missing", "No SSH client", "server.example.com", null,
    "OpenSSH client was not found. Install the ssh client and try the node again."],
  ["remote-command-missing", "AlphaGSM not found", "bare.example.com", null,
    "alphagsm wasn't found on bare.example.com. Set the full path in this machine's connection settings."],
  ["remote-path-missing", "Data folder missing", "empty.example.com", null,
    "The AlphaGSM data folder .alphagsm/conf doesn't exist on the remote machine."],
];

const sshUnreachableNodes: SshNode[] = sshUnreachableCases.map(([kind, name, host, jump]) => (
  { id: `ssh-${kind}`, name, host, user: "operator", port: 22, identityFile: null, jump, remoteBin: "alphagsm", remoteDataPath: ".alphagsm/conf", remoteApiPort: null }
));

const screenshotScenarios: Record<ScreenshotScenarioName, ScreenshotScenario> = {
  "ssh-unreachable": {
    name: "ssh-unreachable",
    label: "Unreachable SSH machines preview",
    actorLabel: "Preview operator session",
    localEnvironmentState: { status: "ready", environment: localEnvironment, error: null, refresh: createNoopRefresh },
    remoteServers: [],
    remoteNodes: [],
    configFiles: { user: localEnvironment.userConfig, system: localEnvironment.systemConfig },
    gameModules: localGameModules,
    serverDetails: localServerDetails,
    sshNodes: sshUnreachableNodes,
    sshErrorsByNode: Object.fromEntries(sshUnreachableCases.map(([kind, , , , message]) => [`ssh-${kind}`, message])),
    sshFailureKindsByNode: Object.fromEntries(sshUnreachableCases.map(([kind]) => [`ssh-${kind}`, kind])),
    sshHostKeyScansByNode: {
      "ssh-host-key-unknown": {
        line: "new.example.com ssh-ed25519 AAAAexample-preview-key",
        fingerprint: "SHA256:example-offered-fingerprint",
      },
      "ssh-host-key-changed": { change: {
        oldKeyType: "ssh-ed25519", oldFingerprint: "SHA256:example-trusted-fingerprint",
        newKeyType: "ssh-ed25519", newFingerprint: "SHA256:example-offered-fingerprint",
      } },
    },
  },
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
    sshErrorsByNode: { "ssh-offline": "pending.ssh.example's host key isn't trusted yet. Review its fingerprint to trust it." },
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
    scenarioName === "ssh-fleet" ||
    scenarioName === "ssh-unreachable"
  ) {
    return screenshotScenarios[scenarioName];
  }

  return null;
}
