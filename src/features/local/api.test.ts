import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CreateLocalServerResult,
  InstallLocalAlphaGsmResult,
  LocalGameModule,
  LocalEnvironmentDetails,
  LocalServerFileContent,
  LocalServerModuleCommandResult,
  LocalServerModuleCommandsPayload,
  LocalServerModState,
  LocalServerFileOperationResult,
  LocalServerCommandResult,
  LocalServerDetails,
  LocalServerSettingUpdateResult,
  LocalServerSettingsPayload,
} from "./api";

const invokeMock = vi.fn();
const isTauriRuntimeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

vi.mock("../../platform/runtime", () => ({
  isTauriRuntime: isTauriRuntimeMock,
}));

describe("local api", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    isTauriRuntimeMock.mockReset();
  });

  it("passes a new server's exact installation override to native create", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const api = await import("./api");
    await api.createLocalServerStreaming("job-folder", "friday", "tf2", true, undefined, undefined, "/srv/friday");
    expect(invokeMock).toHaveBeenCalledWith("create_local_server_streaming", {
      jobId: "job-folder", serverId: "friday", moduleId: "tf2", runSetup: true, installDirectory: "/srv/friday",
    });
  });
  it("supports an explicit folder for legacy native registration without affecting omitted arguments", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const api = await import("./api");
    await api.createLocalServer("friday", "tf2", false, "/srv/friday");
    expect(invokeMock).toHaveBeenCalledWith("create_local_server_command", { serverId: "friday", moduleId: "tf2", runSetup: false, installDirectory: "/srv/friday" });
  });

  it("passes declared nonsecret setup choices only to the native operation", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const { createLocalServerStreaming } = await import("./api");
    const setupValues = { port: 7788, directory: "/tmp/friday-night", version: "1.4.5" };
    await createLocalServerStreaming("install-job", "friday-night", "terraria.vanilla", true, false, setupValues);
    expect(invokeMock).toHaveBeenCalledWith("create_local_server_streaming", {
      jobId: "install-job", serverId: "friday-night", moduleId: "terraria.vanilla", runSetup: true,
      eulaAccepted: false, setupValues,
    });
  });

  it("returns an unsupported local environment in browser mode", async () => {
    isTauriRuntimeMock.mockReturnValue(false);

    const { discoverLocalEnvironment } = await import("./api");
    const environment = await discoverLocalEnvironment();

    expect(environment.supported).toBe(false);
    expect(environment.alphagsmInstalled).toBe(false);
    expect(environment.configAccessible).toBe(false);
    expect(environment.issues).toContain(
      "Local AlphaGSM discovery is only available in the desktop app.",
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("invokes Tauri discovery when desktop runtime is available", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const discovery: LocalEnvironmentDetails = {
      supported: true,
      alphagsmInstalled: true,
      configAccessible: true,
      dockerAvailable: true,
      runtimeBackend: "subprocess",
      issues: [],
      alphagsmRoot: "/workspace/AlphaGSM",
      systemConfig: {
        scope: "system",
        path: "/workspace/AlphaGSM/alphagsm.conf",
        exists: true,
        contents: "[runtime]\nbackend=docker\n",
        readError: null,
      },
      userConfig: {
        scope: "user",
        path: "/home/user/.alphagsm/alphagsm.conf",
        exists: true,
        contents: "",
        readError: null,
      },
      serverDataPath: "/home/user/.alphagsm/conf",
      servers: [{ id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json" }],
    };
    invokeMock.mockResolvedValue(discovery);

    const { discoverLocalEnvironment } = await import("./api");

    await expect(discoverLocalEnvironment()).resolves.toEqual(discovery);
    expect(invokeMock).toHaveBeenCalledWith("discover_local_environment");

    await discoverLocalEnvironment(true);
    expect(invokeMock).toHaveBeenLastCalledWith("discover_local_environment", { refresh: true });
  });

  it("inspects the selected game's prerequisites through the desktop bridge", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const report = { moduleId: "tf2", checks: [{ id: "host", state: "ready", message: "Computer ready" }] };
    invokeMock.mockResolvedValue(report);
    const { inspectLocalSetup } = await import("./api");
    await expect(inspectLocalSetup("tf2")).resolves.toEqual(report);
    expect(invokeMock).toHaveBeenCalledWith("inspect_local_setup", { moduleId: "tf2" });
  });

  it("never invokes local setup inspection from a hosted browser", async () => {
    isTauriRuntimeMock.mockReturnValue(false);
    const { inspectLocalSetup } = await import("./api");
    const report = await inspectLocalSetup("tf2");
    expect(report.moduleId).toBe("tf2");
    expect(report.checks).toEqual([expect.objectContaining({ id: "host", state: "unavailable" })]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("bootstraps a desktop AlphaGSM install through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const result: InstallLocalAlphaGsmResult = {
      success: true,
      sourceRoot: "/workspace/AlphaGSM",
      installRoot: "/home/user/.local/share/alphagsm-desktop/AlphaGSM",
      systemConfigPath: "/home/user/.local/share/alphagsm-desktop/AlphaGSM/alphagsm.conf",
      commandPreview:
        "python3 -m venv /home/user/.local/share/alphagsm-desktop/AlphaGSM/.venv && /home/user/.local/share/alphagsm-desktop/AlphaGSM/.venv/bin/python -m pip install --upgrade pip && /home/user/.local/share/alphagsm-desktop/AlphaGSM/.venv/bin/python -m pip install -r requirements.txt",
      stdout: "Copied bundled AlphaGSM source\n",
      stderr: "",
    };
    invokeMock.mockResolvedValue(result);

    const { installLocalAlphaGsm } = await import("./api");

    await expect(installLocalAlphaGsm()).resolves.toEqual(result);
    expect(invokeMock).toHaveBeenCalledWith("install_local_alphagsm_command");
  });

  it("reads a local config file through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockResolvedValue({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "[runtime]\nbackend=process\n",
      readError: null,
    });

    const { readLocalConfig } = await import("./api");

    await expect(readLocalConfig("user")).resolves.toEqual({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "[runtime]\nbackend=process\n",
      readError: null,
    });
    expect(invokeMock).toHaveBeenCalledWith("read_local_config", {
      scope: "user",
    });
  });

  it("writes a local config file through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const result = {
      file: {
        scope: "system",
        path: "/workspace/AlphaGSM/alphagsm.conf",
        exists: true,
        contents: "[runtime]\nbackend=docker\n",
        readError: null,
        modifiedMs: 1700000000000,
      },
      warnings: [],
    };
    invokeMock.mockResolvedValue(result);

    const { writeLocalConfig } = await import("./api");

    await expect(
      writeLocalConfig("system", "[runtime]\nbackend=docker\n", 1699999999000),
    ).resolves.toEqual(result);
    expect(invokeMock).toHaveBeenCalledWith("write_local_config", {
      scope: "system",
      contents: "[runtime]\nbackend=docker\n",
      expectedModifiedMs: 1699999999000,
    });
  });

  it("rejects config operations outside the desktop runtime", async () => {
    isTauriRuntimeMock.mockReturnValue(false);

    const { readLocalConfig, writeLocalConfig } = await import("./api");

    await expect(readLocalConfig("user")).rejects.toThrow(
      "Local AlphaGSM config access is only available in the desktop app.",
    );
    await expect(writeLocalConfig("user", "")).rejects.toThrow(
      "Local AlphaGSM config access is only available in the desktop app.",
    );
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("reads local server details through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const details: LocalServerDetails = {
      id: "tf2-main",
      path: "/home/user/.alphagsm/conf/tf2-main.json",
      module: "tf2",
      runtimeBackend: "docker",
      runtimeFamily: "steamcmd-linux",
      directory: "/home/user/.alphagsm/servers/tf2-main",
      executableName: "srcds_run",
      containerName: "alphagsm-tf2-main",
      image: "ghcr.io/sectoralpha/runtime",
      networkMode: "bridge",
      stopMode: "exec-console",
      version: "7561",
      primaryPort: 27015,
      queryPort: 27015,
      mounts: [],
      ports: [],
      backupFiles: ["world", "server.properties"],
      backupProfiles: [
        {
          name: "default",
          base: null,
          replaceTargets: false,
          targets: ["world", "server.properties"],
        },
      ],
      backupSchedule: [{ profile: "default", maxAge: 30, ageUnit: "days" }],
      modifiedAtUnixMs: 1777600000000,
      consoleSupported: true,
    };
    invokeMock.mockResolvedValue(details);

    const { readLocalServerDetails } = await import("./api");

    await expect(
      readLocalServerDetails("/home/user/.alphagsm/conf/tf2-main.json"),
    ).resolves.toEqual(details);
    expect(invokeMock).toHaveBeenCalledWith("read_local_server_details", {
      path: "/home/user/.alphagsm/conf/tf2-main.json",
    });
  });

  it("reads local server files through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const listing = {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      currentPath: "cfg",
      parentPath: null,
      entries: [
        {
          name: "server.cfg",
          path: "cfg/server.cfg",
          entryType: "file" as const,
          sizeBytes: 512,
          modifiedAtUnixMs: 1777600000000,
        },
      ],
    };
    invokeMock.mockResolvedValue(listing);

    const { readLocalServerFiles } = await import("./api");

    await expect(
      readLocalServerFiles("/home/user/.alphagsm/servers/tf2-main", "cfg"),
    ).resolves.toEqual(listing);
    expect(invokeMock).toHaveBeenCalledWith("read_local_server_files", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      relativePath: "cfg",
    });
  });

  it("manages local server files through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);

    const fileContent: LocalServerFileContent = {
      name: "server.cfg",
      path: "cfg/server.cfg",
      content: "hostname=Alpha\n",
      editable: true,
      sizeBytes: 16,
      modifiedAtUnixMs: 1777600000000,
    };
    const operationResult: LocalServerFileOperationResult = {
      path: "cfg/new.txt",
      entryType: "file",
      message: "Uploaded file cfg/new.txt.",
    };
    invokeMock
      .mockResolvedValueOnce(fileContent)
      .mockResolvedValueOnce(operationResult)
      .mockResolvedValueOnce(operationResult)
      .mockResolvedValueOnce(operationResult)
      .mockResolvedValueOnce(operationResult)
      .mockResolvedValueOnce(operationResult)
      .mockResolvedValueOnce(operationResult)
      .mockResolvedValueOnce(operationResult)
      .mockResolvedValueOnce(operationResult);

    const {
      archiveLocalServerPath,
      createLocalServerDirectory,
      createLocalServerFile,
      deleteLocalServerPath,
      extractLocalServerArchive,
      moveLocalServerPath,
      readLocalServerFileContent,
      updateLocalServerFile,
      uploadLocalServerFile,
    } = await import("./api");

    await expect(
      readLocalServerFileContent("/home/user/.alphagsm/servers/tf2-main", "cfg/server.cfg"),
    ).resolves.toEqual(fileContent);
    expect(invokeMock).toHaveBeenNthCalledWith(1, "read_local_server_file_content", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      relativePath: "cfg/server.cfg",
    });

    await expect(
      createLocalServerDirectory("/home/user/.alphagsm/servers/tf2-main", "cfg", "extra"),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "create_local_server_directory", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      parentPath: "cfg",
      name: "extra",
    });

    await expect(
      createLocalServerFile("/home/user/.alphagsm/servers/tf2-main", "cfg/new.txt", "hello"),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(3, "create_local_server_file", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      relativePath: "cfg/new.txt",
      content: "hello",
    });

    await expect(
      updateLocalServerFile("/home/user/.alphagsm/servers/tf2-main", "cfg/new.txt", "hello2"),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(4, "update_local_server_file", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      relativePath: "cfg/new.txt",
      content: "hello2",
    });

    await expect(
      uploadLocalServerFile(
        "/home/user/.alphagsm/servers/tf2-main",
        "cfg",
        "new.txt",
        "hello3",
      ),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(5, "upload_local_server_file", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      targetPath: "cfg",
      fileName: "new.txt",
      content: "hello3",
    });

    await expect(
      deleteLocalServerPath("/home/user/.alphagsm/servers/tf2-main", "cfg/new.txt"),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(6, "delete_local_server_path", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      relativePath: "cfg/new.txt",
    });

    await expect(
      moveLocalServerPath(
        "/home/user/.alphagsm/servers/tf2-main",
        "cfg/new.txt",
        "cfg/renamed.txt",
      ),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(7, "move_local_server_path", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      sourcePath: "cfg/new.txt",
      destinationPath: "cfg/renamed.txt",
    });

    await expect(
      archiveLocalServerPath(
        "/home/user/.alphagsm/servers/tf2-main",
        "cfg",
        "cfg.zip",
      ),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(8, "archive_local_server_path", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      sourcePath: "cfg",
      destinationPath: "cfg.zip",
    });

    await expect(
      extractLocalServerArchive(
        "/home/user/.alphagsm/servers/tf2-main",
        "cfg.zip",
        null,
      ),
    ).resolves.toEqual(operationResult);
    expect(invokeMock).toHaveBeenNthCalledWith(9, "extract_local_server_archive", {
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      archivePath: "cfg.zip",
      destinationPath: null,
    });
  });

  it("reads local activity and manages schedules through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock
      .mockResolvedValueOnce([
        {
          id: "local-activity-1",
          actorName: "Local Operator",
          action: "backup",
          target: "tf2-main",
          summary: "Ran a manual backup before the evening rotation.",
          result: "success",
          occurredAt: "2026-05-15T18:12:00.000Z",
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "local-schedule-1",
          name: "Nightly Backup",
          action: "backup",
          cadence: "Every day at 03:00",
          enabled: true,
          actorName: "Local Operator",
          nextRunAt: "2026-05-17T03:00:00.000Z",
          lastRunAt: "2026-05-16T03:00:00.000Z",
          command: null,
        },
      ])
      .mockResolvedValueOnce({
        id: "local-schedule-2",
        name: "Patch Window Restart",
        action: "restart",
        cadence: "Every Saturday at 08:00",
        enabled: true,
        actorName: "Local Operator",
        nextRunAt: "2026-05-17T12:00:00.000Z",
        lastRunAt: null,
        command: null,
      })
      .mockResolvedValueOnce({
        id: "local-schedule-1",
        name: "Nightly Backup",
        action: "backup",
        cadence: "Every day at 03:00",
        enabled: false,
        actorName: "Local Operator",
        nextRunAt: "2026-05-17T03:00:00.000Z",
        lastRunAt: "2026-05-16T03:00:00.000Z",
        command: null,
      })
      .mockResolvedValueOnce({
        scheduleId: "local-schedule-1",
        message: "Deleted schedule Nightly Backup.",
      });

    const {
      createLocalServerSchedule,
      deleteLocalServerSchedule,
      readLocalServerActivity,
      readLocalServerSchedules,
      setLocalServerScheduleEnabled,
    } = await import("./api");

    await expect(readLocalServerActivity("tf2-main")).resolves.toHaveLength(1);
    expect(invokeMock).toHaveBeenNthCalledWith(1, "read_local_server_activity", {
      serverId: "tf2-main",
    });

    await expect(readLocalServerSchedules("tf2-main")).resolves.toHaveLength(1);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "read_local_server_schedules", {
      serverId: "tf2-main",
    });

    await expect(
      createLocalServerSchedule(
        "tf2-main",
        "Patch Window Restart",
        "restart",
        "Every Saturday at 08:00",
        null,
      ),
    ).resolves.toMatchObject({ id: "local-schedule-2" });
    expect(invokeMock).toHaveBeenNthCalledWith(3, "create_local_server_schedule", {
      serverId: "tf2-main",
      name: "Patch Window Restart",
      action: "restart",
      cadence: "Every Saturday at 08:00",
      command: null,
    });

    await expect(
      setLocalServerScheduleEnabled("tf2-main", "local-schedule-1", false),
    ).resolves.toMatchObject({ enabled: false });
    expect(invokeMock).toHaveBeenNthCalledWith(4, "set_local_server_schedule_enabled", {
      serverId: "tf2-main",
      scheduleId: "local-schedule-1",
      enabled: false,
    });

    await expect(deleteLocalServerSchedule("tf2-main", "local-schedule-1")).resolves.toEqual({
      scheduleId: "local-schedule-1",
      message: "Deleted schedule Nightly Backup.",
    });
    expect(invokeMock).toHaveBeenNthCalledWith(5, "delete_local_server_schedule", {
      serverId: "tf2-main",
      scheduleId: "local-schedule-1",
    });
  });

  it("connects to a local server console through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockResolvedValue({
      launched: true,
      terminal: "external-terminal",
      commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main connect",
    });

    const { connectLocalServerConsole } = await import("./api");

    await expect(connectLocalServerConsole("tf2-main")).resolves.toEqual({
      launched: true,
      terminal: "external-terminal",
      commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main connect",
    });
    expect(invokeMock).toHaveBeenCalledWith("connect_local_server_console", {
      serverId: "tf2-main",
    });
  });

  it("tells the desktop bridge when the console view is ready", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockResolvedValue(undefined);

    const { markLocalServerConsoleReady } = await import("./api");

    await markLocalServerConsoleReady("console-session-1");
    expect(invokeMock).toHaveBeenCalledWith("local_server_console_ready", {
      sessionId: "console-session-1",
    });
  });

  it("runs an allowlisted local server command through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const result: LocalServerCommandResult = {
      command: "status",
      commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main status",
      success: true,
      exitCode: 0,
      stdout: "Server is running as docker container\n",
      stderr: "",
    };
    invokeMock.mockResolvedValue(result);

    const { runLocalServerCommand } = await import("./api");

    await expect(runLocalServerCommand("tf2-main", "status")).resolves.toEqual(
      result,
    );
    expect(invokeMock).toHaveBeenCalledWith("run_local_server_command", {
      serverId: "tf2-main",
      command: "status",
      input: undefined,
      lines: undefined,
    });
  });

  it("lists local game modules through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const modules: LocalGameModule[] = [
      {
        id: "tf2",
        displayName: "Team Fortress 2",
        namespace: null,
        aliases: ["tf"],
        supported: true,
        disabledReason: null,
      },
    ];
    invokeMock.mockResolvedValue(modules);

    const { listLocalGameModules } = await import("./api");

    await expect(listLocalGameModules()).resolves.toEqual(modules);
    expect(invokeMock).toHaveBeenCalledWith("list_local_game_modules_command");
  });

  it("creates a local server through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const result: CreateLocalServerResult = {
      serverId: "tf2-main",
      moduleId: "tf2",
      setupRequested: true,
      success: true,
      exitCode: 0,
      commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main create tf2 setup --noask",
      stdout: "Created server tf2-main\n",
      stderr: "",
    };
    invokeMock.mockResolvedValue(result);

    const { createLocalServer } = await import("./api");

    await expect(createLocalServer("tf2-main", "tf2", true)).resolves.toEqual(result);
    expect(invokeMock).toHaveBeenCalledWith("create_local_server_command", {
      serverId: "tf2-main",
      moduleId: "tf2",
      runSetup: true,
    });
  });

  it("reads schema-backed local server settings through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const payload: LocalServerSettingsPayload = {
      serverId: "tf2-main",
      moduleId: "tf2",
      settings: [
        {
          canonicalKey: "hostname",
          storageKey: "hostname",
          description: "Server name shown to players.",
          valueType: "string",
          applyTo: ["datastore"],
          aliases: ["servername"],
          secret: false,
          examples: ["Sector Alpha TF2"],
          hasValue: true,
          currentValue: "Sector Alpha TF2",
          displayValue: "Sector Alpha TF2",
        },
      ],
    };
    invokeMock.mockResolvedValue(payload);

    const { readLocalServerSettings } = await import("./api");

    await expect(readLocalServerSettings("tf2-main")).resolves.toEqual(payload);
    expect(invokeMock).toHaveBeenCalledWith("read_local_server_settings_command", {
      serverId: "tf2-main",
    });
  });

  it("writes a schema-backed local server setting through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const result: LocalServerSettingUpdateResult = {
      serverId: "tf2-main",
      canonicalKey: "hostname",
      storageKey: "hostname",
      success: true,
      currentValue: "Sector Alpha Ops",
      displayValue: "Sector Alpha Ops",
    };
    invokeMock.mockResolvedValue(result);

    const { writeLocalServerSetting } = await import("./api");

    await expect(
      writeLocalServerSetting("tf2-main", "hostname", "Sector Alpha Ops"),
    ).resolves.toEqual(result);
    expect(invokeMock).toHaveBeenCalledWith("write_local_server_setting_command", {
      serverId: "tf2-main",
      key: "hostname",
      value: "Sector Alpha Ops",
    });
  });

  it("reads module-specific local server commands through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const payload: LocalServerModuleCommandsPayload = {
      serverId: "tf2-main",
      moduleId: "tf2",
      commands: [
        {
          name: "mod",
          description: "Manage server-side mods.",
          requiredArguments: [
            { name: "ACTION", description: "mod action", required: true },
          ],
          optionalArguments: [],
        },
      ],
    };
    invokeMock.mockResolvedValue(payload);

    const { readLocalServerModuleCommands } = await import("./api");

    await expect(readLocalServerModuleCommands("tf2-main")).resolves.toEqual(payload);
    expect(invokeMock).toHaveBeenCalledWith("read_local_server_module_commands_command", {
      serverId: "tf2-main",
    });
  });

  it("runs a module-specific local server command through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const result: LocalServerModuleCommandResult = {
      serverId: "tf2-main",
      command: "mod",
      args: ["list"],
      success: true,
      exitCode: 0,
      stdout: "Desired mods: []\nInstalled mods: []\n",
      stderr: "",
    };
    invokeMock.mockResolvedValue(result);

    const { runLocalServerModuleCommand } = await import("./api");

    await expect(runLocalServerModuleCommand("tf2-main", "mod", ["list"])).resolves.toEqual(
      result,
    );
    expect(invokeMock).toHaveBeenCalledWith("run_local_server_module_command_command", {
      serverId: "tf2-main",
      command: "mod",
      args: ["list"],
    });
  });

  it("reads local server mod state through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const payload: LocalServerModState = {
      serverId: "tf2-main",
      moduleId: "tf2",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {
        curated: [{ requested_id: "sourcemod", resolved_id: "sourcemod.stable" }],
      },
      installed: [
        {
          source_type: "curated",
          resolved_id: "sourcemod.stable",
          installed_files: ["tf/addons/sourcemod/bin/sourcemod_mm_i486.so"],
        },
      ],
      lastApply: "success",
      errors: [],
    };
    invokeMock.mockResolvedValue(payload);

    const { readLocalServerModState } = await import("./api");

    await expect(readLocalServerModState("tf2-main")).resolves.toEqual(payload);
    expect(invokeMock).toHaveBeenCalledWith("read_local_server_mod_state_command", {
      serverId: "tf2-main",
    });
  });

  it("removes a desired mod entry through Tauri", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const payload: LocalServerModState = {
      serverId: "tf2-main",
      moduleId: "tf2",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {
        curated: [],
      },
      installed: [],
      lastApply: "success",
      errors: [],
    };
    invokeMock.mockResolvedValue(payload);

    const { removeLocalServerDesiredMod } = await import("./api");

    await expect(removeLocalServerDesiredMod("tf2-main", "curated", 0)).resolves.toEqual(payload);
    expect(invokeMock).toHaveBeenCalledWith("remove_local_server_desired_mod_command", {
      serverId: "tf2-main",
      source: "curated",
      index: 0,
    });
  });
});

describe("backup archive bridge", () => {
 it("binds listing and restore to the selected server and exact archive filename", async () => {
  isTauriRuntimeMock.mockReturnValue(true);
  const {listLocalServerBackupArchives, runLocalServerJobStreaming, cancelLocalJob} = await import("./api");
  await listLocalServerBackupArchives("friday.vanilla");
  expect(invokeMock).toHaveBeenCalledWith("list_local_server_backup_archives", {serverId:"friday.vanilla"});
  await runLocalServerJobStreaming("restore-job","friday.vanilla","restore","full 2026.zip");
  expect(invokeMock).toHaveBeenCalledWith("run_local_server_job_streaming", {jobId:"restore-job",serverId:"friday.vanilla",command:"restore",archive:"full 2026.zip"});
  await cancelLocalJob("restore-job");
  expect(invokeMock).toHaveBeenCalledWith("cancel_local_job", {jobId:"restore-job"});
 });
});
