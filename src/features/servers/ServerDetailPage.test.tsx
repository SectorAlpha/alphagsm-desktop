import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerDetailPage } from "./ServerDetailPage";
import unknownStart from "../jobs/__fixtures__/alphagsm/unknown-start.txt?raw";
import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import * as serverConnection from "./serverConnection";

const jobBridge = vi.hoisted(() => ({
  tauri: false,
  run: vi.fn(),
  finishHandlers: new Set<(event: { payload: { jobId: string; exitCode: number | null; cancelled?: boolean } }) => void>(),
  consoleHandlers: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  calls: [] as string[],
}));
vi.mock("../../platform/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/runtime")>();
  return { ...actual, isTauriRuntime: () => jobBridge.tauri };
});
vi.mock("@tauri-apps/api/event", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/event")>();
  return {
    ...actual,
    listen: async (name: string, handler: (event: { payload: { jobId: string; exitCode: number | null } }) => void) => {
      if (!jobBridge.tauri) return actual.listen(name, handler);
      if (name.startsWith("alphagsm-console-")) {
        jobBridge.calls.push(`listen:${name}`);
        const handlers = jobBridge.consoleHandlers.get(name) ?? new Set();
        jobBridge.consoleHandlers.set(name, handlers);
        const consoleHandler = handler as (event: { payload: unknown }) => void;
        handlers.add(consoleHandler);
        return () => { handlers.delete(consoleHandler); };
      }
      if (name !== "job:finish") return () => undefined;
      jobBridge.finishHandlers.add(handler);
      return () => { jobBridge.finishHandlers.delete(handler); };
    },
  };
});
vi.mock("../setup/deviceState", async (importOriginal) => ({
  ...await importOriginal<typeof import("../setup/deviceState")>(),
  persistDeviceState: async () => undefined,
}));

afterEach(cleanup);

const {
  readLocalServerDetailsMock,
  readLocalServerFileContentMock,
  readLocalServerFilesMock,
  createLocalServerDirectoryMock,
  createLocalServerFileMock,
  updateLocalServerFileMock,
  uploadLocalServerFileMock,
  deleteLocalServerPathMock,
  moveLocalServerPathMock,
  archiveLocalServerPathMock,
  extractLocalServerArchiveMock,
  connectLocalServerConsoleMock,
  markLocalServerConsoleReadyMock,
  closeLocalServerConsoleSessionMock,
  runLocalServerCommandMock,
  readLocalServerActivityMock,
  readLocalServerSchedulesMock,
  createLocalServerScheduleMock,
  setLocalServerScheduleEnabledMock,
  deleteLocalServerScheduleMock,
  readLocalServerSettingsMock,
  writeLocalServerSettingMock,
  readLocalServerModuleCommandsMock,
  readLocalServerModStateMock,
  removeLocalServerDesiredModMock,
  runLocalServerModuleCommandMock,
  readRemoteServerDetailsMock,
  runRemoteServerCommandMock,
  readRemoteServerActivityMock,
  readRemoteServerSchedulesMock,
  createRemoteServerScheduleMock,
  setRemoteServerScheduleEnabledMock,
  deleteRemoteServerScheduleMock,
  readRemoteServerSettingsMock,
  updateRemoteServerSettingMock,
  readRemoteServerModuleCommandsMock,
  runRemoteServerModuleCommandMock,
  readRemoteServerModStateMock,
  removeRemoteServerDesiredModMock,
  listRemoteServerFilesMock,
  readRemoteServerFileContentMock,
  createRemoteServerDirectoryMock,
  createRemoteServerFileMock,
  updateRemoteServerFileMock,
  uploadRemoteServerFileMock,
  deleteRemoteServerPathMock,
  moveRemoteServerPathMock,
  archiveRemoteServerPathMock,
  extractRemoteServerArchiveMock,
  remoteApiState,
  remoteAccessState,
} = vi.hoisted(() => ({
  readLocalServerDetailsMock: vi.fn(),
  readLocalServerFileContentMock: vi.fn(),
  readLocalServerFilesMock: vi.fn(),
  createLocalServerDirectoryMock: vi.fn(),
  createLocalServerFileMock: vi.fn(),
  updateLocalServerFileMock: vi.fn(),
  uploadLocalServerFileMock: vi.fn(),
  deleteLocalServerPathMock: vi.fn(),
  moveLocalServerPathMock: vi.fn(),
  archiveLocalServerPathMock: vi.fn(),
  extractLocalServerArchiveMock: vi.fn(),
  connectLocalServerConsoleMock: vi.fn(),
  markLocalServerConsoleReadyMock: vi.fn(),
  closeLocalServerConsoleSessionMock: vi.fn(),
  runLocalServerCommandMock: vi.fn(),
  readLocalServerActivityMock: vi.fn(),
  readLocalServerSchedulesMock: vi.fn(),
  createLocalServerScheduleMock: vi.fn(),
  setLocalServerScheduleEnabledMock: vi.fn(),
  deleteLocalServerScheduleMock: vi.fn(),
  readLocalServerSettingsMock: vi.fn(),
  writeLocalServerSettingMock: vi.fn(),
  readLocalServerModuleCommandsMock: vi.fn(),
  readLocalServerModStateMock: vi.fn(),
  removeLocalServerDesiredModMock: vi.fn(),
  runLocalServerModuleCommandMock: vi.fn(),
  readRemoteServerDetailsMock: vi.fn(),
  runRemoteServerCommandMock: vi.fn(),
  readRemoteServerActivityMock: vi.fn(),
  readRemoteServerSchedulesMock: vi.fn(),
  createRemoteServerScheduleMock: vi.fn(),
  setRemoteServerScheduleEnabledMock: vi.fn(),
  deleteRemoteServerScheduleMock: vi.fn(),
  readRemoteServerSettingsMock: vi.fn(),
  updateRemoteServerSettingMock: vi.fn(),
  readRemoteServerModuleCommandsMock: vi.fn(),
  runRemoteServerModuleCommandMock: vi.fn(),
  readRemoteServerModStateMock: vi.fn(),
  removeRemoteServerDesiredModMock: vi.fn(),
  listRemoteServerFilesMock: vi.fn(),
  readRemoteServerFileContentMock: vi.fn(),
  createRemoteServerDirectoryMock: vi.fn(),
  createRemoteServerFileMock: vi.fn(),
  updateRemoteServerFileMock: vi.fn(),
  uploadRemoteServerFileMock: vi.fn(),
  deleteRemoteServerPathMock: vi.fn(),
  moveRemoteServerPathMock: vi.fn(),
  archiveRemoteServerPathMock: vi.fn(),
  extractRemoteServerArchiveMock: vi.fn(),
  remoteApiState: { configured: false },
  remoteAccessState: {
    controllerConfigured: false,
    remoteAuthAvailable: true,
    sessionReady: true,
    enabled: false,
  },
}));

vi.mock("../local/useLocalEnvironment", () => ({
  useLocalEnvironment: () => ({
    status: "ready",
    environment: {
      supported: true,
      alphagsmInstalled: true,
      configAccessible: true,
      dockerAvailable: false,
      runtimeBackend: "subprocess",
      issues: [],
      alphagsmRoot: "/workspace/AlphaGSM",
      systemConfig: {
        scope: "system",
        path: "/workspace/AlphaGSM/alphagsm.conf",
        exists: true,
        contents: "",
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
      servers: [
        { id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json" },
      ],
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("../local/api", () => ({
  readLocalServerDetails: readLocalServerDetailsMock,
  readLocalServerFileContent: readLocalServerFileContentMock,
  readLocalServerFiles: readLocalServerFilesMock,
  createLocalServerDirectory: createLocalServerDirectoryMock,
  createLocalServerFile: createLocalServerFileMock,
  updateLocalServerFile: updateLocalServerFileMock,
  uploadLocalServerFile: uploadLocalServerFileMock,
  deleteLocalServerPath: deleteLocalServerPathMock,
  moveLocalServerPath: moveLocalServerPathMock,
  archiveLocalServerPath: archiveLocalServerPathMock,
  extractLocalServerArchive: extractLocalServerArchiveMock,
  connectLocalServerConsole: connectLocalServerConsoleMock,
  markLocalServerConsoleReady: markLocalServerConsoleReadyMock,
  closeLocalServerConsoleSession: closeLocalServerConsoleSessionMock,
  runLocalServerCommand: runLocalServerCommandMock,
  readLocalServerActivity: readLocalServerActivityMock,
  readLocalServerSchedules: readLocalServerSchedulesMock,
  createLocalServerSchedule: createLocalServerScheduleMock,
  setLocalServerScheduleEnabled: setLocalServerScheduleEnabledMock,
  deleteLocalServerSchedule: deleteLocalServerScheduleMock,
  readLocalServerSettings: readLocalServerSettingsMock,
  writeLocalServerSetting: writeLocalServerSettingMock,
  readLocalServerModuleCommands: readLocalServerModuleCommandsMock,
  readLocalServerModState: readLocalServerModStateMock,
  removeLocalServerDesiredMod: removeLocalServerDesiredModMock,
  runLocalServerModuleCommand: runLocalServerModuleCommandMock,
  runLocalServerJobStreaming: jobBridge.run,
  cancelLocalJob: vi.fn(),
  JOB_LINE_EVENT: "job:line",
  JOB_FINISH_EVENT: "job:finish",
}));

vi.mock("../../platform/remoteApi", () => ({
  getRemoteApiBaseUrl: () => (remoteApiState.configured ? "https://controller.example" : ""),
  isRemoteApiConfigured: () => remoteApiState.configured,
  getRemoteApiClient: () => ({
    listServers: vi.fn(),
    listNodes: vi.fn(),
    readServerDetails: readRemoteServerDetailsMock,
    runServerCommand: runRemoteServerCommandMock,
    readServerActivity: readRemoteServerActivityMock,
    readServerSchedules: readRemoteServerSchedulesMock,
    createServerSchedule: createRemoteServerScheduleMock,
    setServerScheduleEnabled: setRemoteServerScheduleEnabledMock,
    deleteServerSchedule: deleteRemoteServerScheduleMock,
    readServerSettings: readRemoteServerSettingsMock,
    updateServerSetting: updateRemoteServerSettingMock,
    readServerModuleCommands: readRemoteServerModuleCommandsMock,
    runServerModuleCommand: runRemoteServerModuleCommandMock,
    readServerModState: readRemoteServerModStateMock,
    removeServerDesiredMod: removeRemoteServerDesiredModMock,
    listServerFiles: listRemoteServerFilesMock,
    readServerFileContent: readRemoteServerFileContentMock,
    createServerDirectory: createRemoteServerDirectoryMock,
    createServerFile: createRemoteServerFileMock,
    updateServerFile: updateRemoteServerFileMock,
    uploadServerFile: uploadRemoteServerFileMock,
    deleteServerPath: deleteRemoteServerPathMock,
    moveServerPath: moveRemoteServerPathMock,
    archiveServerPath: archiveRemoteServerPathMock,
    extractServerArchive: extractRemoteServerArchiveMock,
  }),
}));

vi.mock("../../platform/useRemoteAccessState", () => ({
  useRemoteAccessState: () => ({
    controllerConfigured: remoteAccessState.controllerConfigured,
    remoteAuthAvailable: remoteAccessState.remoteAuthAvailable,
    sessionReady: remoteAccessState.sessionReady,
    session: remoteAccessState.enabled
      ? { accessToken: "access-token", refreshToken: "refresh-token", source: "runtime" as const }
      : null,
    enabled: remoteAccessState.enabled,
  }),
}));

describe("ServerDetailPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    URL.createObjectURL = vi.fn(() => "blob:test-download");
    URL.revokeObjectURL = vi.fn();
    readLocalServerDetailsMock.mockReset();
    readLocalServerFileContentMock.mockReset();
    readLocalServerFilesMock.mockReset();
    createLocalServerDirectoryMock.mockReset();
    createLocalServerFileMock.mockReset();
    updateLocalServerFileMock.mockReset();
    uploadLocalServerFileMock.mockReset();
    deleteLocalServerPathMock.mockReset();
    moveLocalServerPathMock.mockReset();
    archiveLocalServerPathMock.mockReset();
    extractLocalServerArchiveMock.mockReset();
    connectLocalServerConsoleMock.mockReset();
    markLocalServerConsoleReadyMock.mockReset();
    closeLocalServerConsoleSessionMock.mockReset().mockResolvedValue(undefined);
    runLocalServerCommandMock.mockReset();
    readLocalServerActivityMock.mockReset();
    readLocalServerSchedulesMock.mockReset();
    createLocalServerScheduleMock.mockReset();
    setLocalServerScheduleEnabledMock.mockReset();
    deleteLocalServerScheduleMock.mockReset();
    readLocalServerSettingsMock.mockReset();
    writeLocalServerSettingMock.mockReset();
    readLocalServerModuleCommandsMock.mockReset();
    readLocalServerModStateMock.mockReset();
    removeLocalServerDesiredModMock.mockReset();
    runLocalServerModuleCommandMock.mockReset();
    readRemoteServerDetailsMock.mockReset();
    runRemoteServerCommandMock.mockReset();
    readRemoteServerActivityMock.mockReset();
    readRemoteServerSchedulesMock.mockReset();
    createRemoteServerScheduleMock.mockReset();
    setRemoteServerScheduleEnabledMock.mockReset();
    deleteRemoteServerScheduleMock.mockReset();
    readRemoteServerSettingsMock.mockReset();
    updateRemoteServerSettingMock.mockReset();
    readRemoteServerModuleCommandsMock.mockReset();
    runRemoteServerModuleCommandMock.mockReset();
    readRemoteServerModStateMock.mockReset();
    removeRemoteServerDesiredModMock.mockReset();
    listRemoteServerFilesMock.mockReset();
    readRemoteServerFileContentMock.mockReset();
    createRemoteServerDirectoryMock.mockReset();
    createRemoteServerFileMock.mockReset();
    updateRemoteServerFileMock.mockReset();
    uploadRemoteServerFileMock.mockReset();
    deleteRemoteServerPathMock.mockReset();
    moveRemoteServerPathMock.mockReset();
    archiveRemoteServerPathMock.mockReset();
    extractRemoteServerArchiveMock.mockReset();
    remoteAccessState.controllerConfigured = false;
    remoteAccessState.remoteAuthAvailable = true;
    remoteAccessState.sessionReady = true;
    remoteAccessState.enabled = false;
    remoteApiState.configured = false;
    readLocalServerActivityMock.mockResolvedValue([]);
    readLocalServerSchedulesMock.mockResolvedValue([]);
    readRemoteServerActivityMock.mockResolvedValue([]);
    readRemoteServerSchedulesMock.mockResolvedValue([]);
  });


  it("keeps a disconnected explicit controller link away from a matching local instance", async () => {
    render(<MemoryRouter initialEntries={["/servers/tf2-main?source=controller"]}><Routes>
      <Route path="/servers/:serverId" element={<ServerDetailPage />} />
    </Routes></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Controller unavailable" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
    expect(readLocalServerDetailsMock).not.toHaveBeenCalled();
    expect(readLocalServerSettingsMock).not.toHaveBeenCalled();
    expect(readRemoteServerDetailsMock).not.toHaveBeenCalled();
  });

  it("keeps a missing explicitly local server out of the controller", async () => {
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    render(<MemoryRouter initialEntries={["/servers/remote-only?source=local"]}><Routes>
      <Route path="/servers/:serverId" element={<ServerDetailPage />} />
    </Routes></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Local server unavailable" })).toBeInTheDocument();
    expect(readRemoteServerDetailsMock).not.toHaveBeenCalled();
    expect(readRemoteServerSettingsMock).not.toHaveBeenCalled();
    expect(readLocalServerSettingsMock).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
  });

  it("runs a controller command on the selected same-ID remote server", async () => {
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    readRemoteServerDetailsMock.mockResolvedValue({
      id: "tf2-main", name: "Remote TF2", status: "running", runtimeBackend: "docker",
      viewerPermissions: { canRunCommands: true, canConnectConsole: true },
      details: null,
    });
    readRemoteServerSettingsMock.mockResolvedValue({ settings: [] });
    readRemoteServerModuleCommandsMock.mockResolvedValue({ commands: [] });
    readRemoteServerModStateMock.mockResolvedValue(null);
    runRemoteServerCommandMock.mockResolvedValue({ command: "status", success: true, stdout: "Running on controller host." });
    render(<MemoryRouter initialEntries={["/servers/tf2-main?source=controller"]}><Routes>
      <Route path="/servers/:serverId" element={<ServerDetailPage />} />
    </Routes></MemoryRouter>);
    await screen.findByRole("heading", { level: 2, name: "Remote TF2" });
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    await waitFor(() => expect(runRemoteServerCommandMock).toHaveBeenCalledWith("tf2-main", "status", expect.anything()));
    expect(screen.getByRole("button", { name: "Connect to Console" })).toBeDisabled();
    expect(readLocalServerDetailsMock).not.toHaveBeenCalled();
    expect(runLocalServerCommandMock).not.toHaveBeenCalled();
    expect(connectLocalServerConsoleMock).not.toHaveBeenCalled();
  });

  function unknownStartResult() {
    const [, output] = unknownStart.split("--- stdout\n");
    const [stdout, stderr] = output.split("--- stderr\n");
    return { success: false, exitCode: 1, stdout, stderr };
  }

  async function renderLocalDetail(details: Record<string, unknown> | null = null) {
    readLocalServerDetailsMock.mockResolvedValue(details);
    readLocalServerSettingsMock.mockResolvedValue({ settings: [] });
    readLocalServerModStateMock.mockResolvedValue({
      serverId: "tf2-main", moduleId: "tf2", supportsMod: true, enabled: true, autoapply: false,
      desired: { curated: [], url: [], gamebanana: [], moddb: [], workshop: [] },
      installed: [], lastApply: null, errors: [],
    });
    readLocalServerModuleCommandsMock.mockResolvedValue({ serverId: "tf2-main", moduleId: "tf2", commands: [
      { name: "mod", description: "Manage server-side mods.", requiredArguments: [], optionalArguments: [], options: [] },
    ] });
    render(<MemoryRouter initialEntries={["/servers/tf2-main"]}><Routes>
      <Route path="/servers/:serverId" element={<ServerDetailPage />} />
    </Routes></MemoryRouter>);
  }

  it("leads a failed server command with its reason, not the help dump", async () => {
    runLocalServerCommandMock.mockResolvedValue({ command: "start", commandPreview: "alphagsm tf2-main start", ...unknownStartResult() });
    await renderLocalDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Start" }));

    const alert = await screen.findByText("AlphaGSM can't find server 'tf2-main'. Check the server name, or create the server first.");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).not.toHaveTextContent("Top-level commands");
    expect(alert).not.toHaveTextContent("exit code");
    expect(screen.getByText("start (failed, exit code 1)")).toBeInTheDocument();
    expect(screen.getByText(/Top-level commands/)).toBeInTheDocument();
  });

  it("detail Start appears in Activity", async () => {
    jobBridge.tauri = true;
    jobBridge.run.mockReset().mockImplementation(async (jobId: string) => jobId);
    try {
      await renderLocalDetail();
      fireEvent.click(await screen.findByRole("button", { name: "Start" }));
      await waitFor(() => expect(jobBridge.run).toHaveBeenCalledWith(expect.any(String), "tf2-main", "start"));
      expect(runLocalServerCommandMock).not.toHaveBeenCalledWith("tf2-main", "start", expect.anything());
      const job = streamingJobRegistry.getSnapshot().activeJobs.find((entry) => entry.serverId === "tf2-main");
      expect(job).toMatchObject({ command: "start", target: { transport: "local" } });
      expect(await screen.findByRole("progressbar", { name: "Job progress" })).toBeInTheDocument();
      for (const handler of [...jobBridge.finishHandlers]) handler({ payload: { jobId: job!.id, exitCode: 0 } });
      await waitFor(() => expect(streamingJobRegistry.getSnapshot().history[0]).toMatchObject({ id: job!.id, status: "completed" }));
    } finally {
      jobBridge.tauri = false;
      streamingJobRegistry.clearHistory();
    }
  });

  it("rechecks the server's state after a cancelled Stop", async () => {
    jobBridge.tauri = true;
    jobBridge.run.mockReset().mockImplementation(async (jobId: string) => jobId);
    const inspect = vi.spyOn(serverConnection, "inspectLocalServerConnection").mockResolvedValue({
      serverId: "tf2-main", runtimeStatus: "running", localAddress: null, externallyVerified: false, message: "Running",
    });
    try {
      await renderLocalDetail();
      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
      await waitFor(() => expect(jobBridge.run).toHaveBeenCalledWith(expect.any(String), "tf2-main", "stop"));
      const job = streamingJobRegistry.getSnapshot().activeJobs.find((entry) => entry.serverId === "tf2-main");
      const before = inspect.mock.calls.length;
      for (const handler of [...jobBridge.finishHandlers]) handler({ payload: { jobId: job!.id, exitCode: null, cancelled: true } });
      await waitFor(() => expect(streamingJobRegistry.getSnapshot().history[0]).toMatchObject({ id: job!.id, status: "cancelled" }));
      await waitFor(() => expect(inspect.mock.calls.length).toBeGreaterThan(before));
    } finally {
      inspect.mockRestore();
      jobBridge.tauri = false;
      streamingJobRegistry.clearHistory();
    }
  });

  it("shows why the console ended when it exits before the view is ready", async () => {
    jobBridge.tauri = true;
    jobBridge.calls.length = 0;
    const emit = (name: string, payload: unknown) => {
      for (const handler of [...(jobBridge.consoleHandlers.get(name) ?? [])]) handler({ payload });
    };
    connectLocalServerConsoleMock.mockImplementation(async () => {
      jobBridge.calls.push("connect");
      return {
        launched: true,
        terminal: "desktop-client-console",
        commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main connect",
        sessionId: "console-session-7",
      };
    });
    // The bridge held the connector's output and exit until the view said it was ready.
    markLocalServerConsoleReadyMock.mockImplementation(async (sessionId: string) => {
      jobBridge.calls.push(`ready:${sessionId}`);
      emit("alphagsm-console-output", { sessionId: "console-session-other", chunk: "unrelated\r\n" });
      emit("alphagsm-console-output", {
        sessionId,
        chunk: "Script started, output log file is '/dev/null'.\r\n"
          + "There is no screen to be resumed matching AlphaGSM#tf2-main.\r\nScript done.\r\n"
          + "Error running Command\r\nScreen Failed with return value: 1\r\n",
      });
      emit("alphagsm-console-exit", { sessionId, exitCode: 1 });
    });
    try {
      await renderLocalDetail({
        id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json", module: "tf2",
        runtimeBackend: "subprocess", mounts: [], ports: [], backupFiles: [], backupProfiles: [],
        backupSchedule: [], consoleSupported: true,
      });
      const connect = await screen.findByRole("button", { name: "Connect to Console" }, { timeout: 5000 });
      await waitFor(() => expect(connect).toBeEnabled());
      fireEvent.click(connect);

      const alert = await screen.findByText(
        "Console ended: server isn't running. Start the server, then connect again.",
      );
      expect(alert).toHaveAttribute("role", "alert");
      expect(alert).not.toHaveTextContent("exit code");
      expect(jobBridge.calls).toEqual([
        "listen:alphagsm-console-output",
        "listen:alphagsm-console-exit",
        "connect",
        "ready:console-session-7",
      ]);
      expect(screen.getByText(/There is no screen to be resumed matching AlphaGSM#tf2-main/)).toBeInTheDocument();
      expect(screen.queryByText(/unrelated/)).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole("button", { name: "Connect to Console" })).toBeEnabled());
      // Listeners are released once the session has ended.
      expect(jobBridge.consoleHandlers.get("alphagsm-console-output")?.size ?? 0).toBe(0);
      expect(jobBridge.consoleHandlers.get("alphagsm-console-exit")?.size ?? 0).toBe(0);
    } finally {
      jobBridge.tauri = false;
    }
  });

  it("releases console listeners and closes the session when the page closes during connect", async () => {
    jobBridge.tauri = true;
    jobBridge.calls.length = 0;
    let finishConnect: (value: unknown) => void = () => undefined;
    connectLocalServerConsoleMock.mockImplementation(() => new Promise((resolve) => { finishConnect = resolve; }));
    try {
      await renderLocalDetail({
        id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json", module: "tf2",
        runtimeBackend: "subprocess", mounts: [], ports: [], backupFiles: [], backupProfiles: [],
        backupSchedule: [], consoleSupported: true,
      });
      const connect = await screen.findByRole("button", { name: "Connect to Console" }, { timeout: 5000 });
      await waitFor(() => expect(connect).toBeEnabled());
      fireEvent.click(connect);
      await waitFor(() => expect(connectLocalServerConsoleMock).toHaveBeenCalled());
      expect(jobBridge.consoleHandlers.get("alphagsm-console-output")?.size).toBe(1);

      cleanup();
      finishConnect({
        launched: true, terminal: "desktop-client-console",
        commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main connect", sessionId: "console-session-9",
      });

      await waitFor(() => expect(closeLocalServerConsoleSessionMock).toHaveBeenCalledWith("console-session-9"));
      expect(jobBridge.consoleHandlers.get("alphagsm-console-output")?.size ?? 0).toBe(0);
      expect(jobBridge.consoleHandlers.get("alphagsm-console-exit")?.size ?? 0).toBe(0);
      expect(markLocalServerConsoleReadyMock).not.toHaveBeenCalled();
    } finally {
      jobBridge.tauri = false;
    }
  });

  it("leads a failed mod command with its reason", async () => {
    runLocalServerModuleCommandMock.mockResolvedValue({
      serverId: "tf2-main", command: "mod", args: ["apply"], success: false, exitCode: 1,
      stdout: "", stderr: "Error running command\n'dir'\n",
    });
    await renderLocalDetail();
    fireEvent.click(await screen.findByRole("button", { name: "Apply Mods" }, { timeout: 5000 }));

    const alert = await screen.findByText("This server isn't set up yet. Run Download & set up first.");
    expect(alert).toHaveAttribute("role", "alert");
    expect(screen.getByText("mod (failed, exit code 1)")).toBeInTheDocument();
  });

  it("puts server actions and console ahead of artwork, metadata and files", () => {
    render(
      <MemoryRouter initialEntries={["/servers/tf2-main?scenario=local"]}>
        <Routes><Route path="/servers/:serverId" element={<ServerDetailPage />} /></Routes>
      </MemoryRouter>,
    );
    const actions = screen.getByRole("region", { name: "Server actions" });
    expect(within(actions).getByRole("heading", { name: "Server actions" })).toBeInTheDocument();
    const consoleCard = screen.getByRole("button", { name: "Console Connected" }).closest("article");
    expect(actions.nextElementSibling).toBe(consoleCard);
    for (const later of [screen.getByRole("region", { name: "tf2-main visual header" }), screen.getByText("Identity"), screen.getByText("Files")]) {
      expect(actions.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(consoleCard!.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(within(actions).getByText("Command Output")).toBeInTheDocument();
    expect(within(actions).getByLabelText("Console input")).toBeInTheDocument();
    for (const name of ["Status", "Info", "Logs", "Doctor", "Start", "Stop", "Restart"]) {
      expect(screen.getAllByRole("button", { name })).toHaveLength(1);
    }
    expect(within(actions).getByRole("button", { name: "Stop" })).toHaveClass("action-button-warn");
    expect(within(actions).getByRole("button", { name: "Restart" })).toHaveClass("action-button-warn");
  });

  it("renders the selected local server details, settings, and connects to console", async () => {
    readLocalServerDetailsMock.mockResolvedValue({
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
      ports: [{ host: 27015, container: 27015, protocol: "udp" }],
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
    });
    readLocalServerFilesMock.mockImplementation(async (_rootPath: string, relativePath?: string) => {
      if (relativePath === "tf") {
        return {
          rootPath: "/home/user/.alphagsm/servers/tf2-main",
          currentPath: "tf",
          parentPath: "",
          entries: [
            {
              name: "cfg",
              path: "tf/cfg",
              entryType: "directory",
              sizeBytes: null,
              modifiedAtUnixMs: 1777600900000,
            },
            {
              name: "server.cfg",
              path: "tf/server.cfg",
              entryType: "file",
              sizeBytes: 1024,
              modifiedAtUnixMs: 1777601200000,
            },
          ],
        };
      }

      return {
        rootPath: "/home/user/.alphagsm/servers/tf2-main",
        currentPath: "",
        parentPath: null,
        entries: [
          {
            name: "tf",
            path: "tf",
            entryType: "directory",
            sizeBytes: null,
            modifiedAtUnixMs: 1777600800000,
          },
          {
            name: "console.log",
            path: "console.log",
            entryType: "file",
            sizeBytes: 14880,
            modifiedAtUnixMs: 1777601400000,
          },
        ],
      };
    });
    connectLocalServerConsoleMock.mockResolvedValue({
      launched: true,
      terminal: "desktop-client-console",
      commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main connect",
      sessionId: "session-1",
    });
    runLocalServerCommandMock.mockImplementation(async (_serverId: string, command: string) => {
      if (command === "logs") {
        return {
          command: "logs",
          commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main logs -n 200",
          success: true,
          exitCode: 0,
          stdout: "L 05/01/2026 - 09:18:43: Server heartbeat stable\nL 05/01/2026 - 09:18:44: Players: 12 humans, 2 bots\n",
          stderr: "",
        };
      }

      return {
        command: "status",
        commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main status",
        success: true,
        exitCode: 0,
        stdout: "Server is running as docker container\n",
        stderr: "",
      };
    });
    readLocalServerSettingsMock.mockResolvedValue({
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
        {
          canonicalKey: "rconpassword",
          storageKey: "rconpassword",
          description: "RCON password.",
          valueType: "string",
          applyTo: ["datastore"],
          aliases: ["rconpass"],
          secret: true,
          examples: [],
          hasValue: true,
          currentValue: "hunter2",
          displayValue: "hunter2",
        },
      ],
    });
    writeLocalServerSettingMock.mockResolvedValue({
      serverId: "tf2-main",
      canonicalKey: "hostname",
      storageKey: "hostname",
      success: true,
      currentValue: "Sector Alpha Ops",
      displayValue: "Sector Alpha Ops",
    });
    readLocalServerModuleCommandsMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      commands: [
        {
          name: "mod",
          description: "Manage server-side mods.",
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
              description: "source type",
              required: false,
            },
            {
              name: "IDENTIFIER",
              description: "mod identifier",
              required: false,
            },
          ],
        },
      ],
    });
    readLocalServerModStateMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {
        curated: [{ requested_id: "sourcemod", resolved_id: "sourcemod.stable" }],
        url: [
          {
            requested_id: "https://mods.example/admin-tools.zip",
            resolved_id: "url.123.admin-tools.zip",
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
      ],
      lastApply: "success",
      errors: [],
    });
    removeLocalServerDesiredModMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {
        curated: [{ requested_id: "sourcemod", resolved_id: "sourcemod.stable" }],
        url: [],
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
      ],
      lastApply: "success",
      errors: [],
    });
    runLocalServerModuleCommandMock.mockResolvedValue({
      serverId: "tf2-main",
      command: "mod",
      args: ["list"],
      success: true,
      exitCode: 0,
      stdout: "Desired mods: []\nInstalled mods: []\n",
      stderr: "",
    });

    render(
      <MemoryRouter initialEntries={["/servers/tf2-main"]}>
        <Routes>
          <Route path="/servers/:serverId" element={<ServerDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(readLocalServerDetailsMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/conf/tf2-main.json",
      );
    });
    await waitFor(() => {
      expect(readLocalServerSettingsMock).toHaveBeenCalledWith("tf2-main");
    });
    await waitFor(() => {
      expect(readLocalServerFilesMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/servers/tf2-main",
        undefined,
      );
    });
    await waitFor(() => {
      expect(readLocalServerModuleCommandsMock).toHaveBeenCalledWith("tf2-main");
    });
    await waitFor(() => {
      expect(readLocalServerModStateMock).toHaveBeenCalledWith("tf2-main");
    });

    expect(
      screen.getByRole("heading", { level: 2, name: "tf2-main" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Sector Alpha contributors")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByText("/home/user/.alphagsm/servers/tf2-main"),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("tf2")).toBeInTheDocument();
    expect(screen.getAllByText("27015").length).toBeGreaterThan(0);
    expect(screen.getByDisplayValue("Sector Alpha TF2")).toBeInTheDocument();
    expect(screen.getByDisplayValue("hunter2")).toHaveAttribute("type", "password");
    expect(screen.getAllByText(/sourcemod\.stable/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/sourcemod_mm_i486\.so/i)).toBeInTheDocument();
    expect(screen.getByText("admin-tools.zip")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit desired mod sourcemod" }));


    expect(screen.getByLabelText("Mod source")).toHaveValue("curated");
    expect(screen.getByLabelText("Family or manifest id")).toHaveValue("sourcemod");

    fireEvent.change(screen.getByLabelText("hostname"), {
      target: { value: "Sector Alpha Ops" },
    });

    fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(writeLocalServerSettingMock).toHaveBeenCalledWith(
        "tf2-main",
        "hostname",
        "Sector Alpha Ops",
      );
    });



    await waitFor(() => {
      expect(screen.getByText("Saved hostname.")).toBeInTheDocument();
    });

    expect(screen.getByText("Backup Profiles")).toBeInTheDocument();
    expect(screen.getByText("Retention Schedule")).toBeInTheDocument();
    expect(screen.getByText("Keep for 14 days")).toBeInTheDocument();

    expect(screen.getByText("Local host")).toBeInTheDocument();

    expect(screen.getAllByText("tf/cfg/server.cfg").length).toBeGreaterThan(0);
    expect(screen.getByText("Files")).toBeInTheDocument();
    expect(screen.getAllByText("console.log").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Open tf" }));

    await waitFor(() => {
      expect(readLocalServerFilesMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/servers/tf2-main",
        "tf",
      );
    });

    await waitFor(() => {
      expect(screen.getByText("tf/server.cfg")).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: "List Mods" })).toBeInTheDocument();
    expect(screen.getByLabelText("Mod source")).toHaveValue("curated");
    fireEvent.click(screen.getByRole("button", { name: "List Mods" }));

    await waitFor(() => {
      expect(runLocalServerModuleCommandMock).toHaveBeenCalledWith("tf2-main", "mod", [
        "list",
      ]);
    });

    await waitFor(() => {
      expect(screen.getByText(/Desired mods:\s*\[\]/i, { selector: "pre" })).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText(/Installed mods:\s*\[\]/i, { selector: "pre" })).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove desired mod https://mods.example/admin-tools.zip",
      }),
    );

    await waitFor(() => {
      expect(removeLocalServerDesiredModMock).toHaveBeenCalledWith(
        "tf2-main",
        "url",
        0,
      );
    });

    await waitFor(() => {
      expect(screen.getByText("Removed https://mods.example/admin-tools.zip.")).toBeInTheDocument();
    });

    expect(
      screen.queryByRole("button", {
        name: "Remove desired mod https://mods.example/admin-tools.zip",
      }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Connect to Console" }));

    await waitFor(() => {
      expect(connectLocalServerConsoleMock).toHaveBeenCalledWith("tf2-main");
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Console attached in the desktop client: \/workspace\/AlphaGSM\/alphagsm tf2-main connect/i),
      ).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText(/Live Console Session/i)).toBeInTheDocument();
    });
    expect(runLocalServerCommandMock).not.toHaveBeenCalledWith("tf2-main", "logs", {
      lines: 200,
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Send to Console" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Status" }));

    await waitFor(() => {
      expect(runLocalServerCommandMock).toHaveBeenCalledWith("tf2-main", "status", {
        input: undefined,
        lines: undefined,
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Server is running as docker container")).toBeInTheDocument();
    });
    // This combined desktop journey has the same bounded budget as the remote
    // journey; individual async assertions retain their normal wait deadlines.
  }, 15000);

  it("manages local server files through the desktop bridge, including upload", async () => {
    const localEntries = new Map<
      string,
      { entryType: "file" | "directory"; content: string | null; modifiedAtUnixMs: number }
    >([
      ["cfg", { entryType: "directory", content: null, modifiedAtUnixMs: 1777600800000 }],
      [
        "server.cfg",
        {
          entryType: "file",
          content: "hostname=Alpha\n",
          modifiedAtUnixMs: 1777601200000,
        },
      ],
    ]);

    const listLocalEntries = (relativePath?: string) => {
      const currentPath = relativePath ?? "";
      return Array.from(localEntries.entries())
        .filter(([entryPath]) => {
          const parts = entryPath.split("/");
          parts.pop();
          return parts.join("/") === currentPath;
        })
        .map(([entryPath, entry]) => ({
          name: entryPath.split("/").pop() ?? entryPath,
          path: entryPath,
          entryType: entry.entryType,
          sizeBytes: entry.entryType === "file" ? (entry.content ?? "").length : null,
          modifiedAtUnixMs: entry.modifiedAtUnixMs,
        }))
        .sort((left, right) => {
          if (left.entryType !== right.entryType) {
            return left.entryType === "directory" ? -1 : 1;
          }
          return left.name.localeCompare(right.name);
        });
    };

    readLocalServerDetailsMock.mockResolvedValue({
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
      backupFiles: [],
      backupProfiles: [],
      backupSchedule: [],
      modifiedAtUnixMs: 1777600000000,
      consoleSupported: true,
    });
    readLocalServerSettingsMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      settings: [],
    });
    readLocalServerModuleCommandsMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      commands: [],
    });
    readLocalServerModStateMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {},
      installed: [],
      lastApply: "success",
      errors: [],
    });
    readLocalServerFilesMock.mockImplementation(async (_rootPath: string, relativePath?: string) => ({
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      currentPath: relativePath ?? "",
      parentPath: !relativePath ? null : "",
      entries: listLocalEntries(relativePath),
    }));
    readLocalServerFileContentMock.mockImplementation(async (_rootPath: string, path: string) => {
      const entry = localEntries.get(path);
      if (!entry || entry.entryType !== "file") {
        throw new Error("Local file path not found.");
      }

      return {
        name: path.split("/").pop() ?? path,
        path,
        content: entry.content,
        editable: true,
        sizeBytes: (entry.content ?? "").length,
        modifiedAtUnixMs: entry.modifiedAtUnixMs,
      };
    });
    createLocalServerDirectoryMock.mockImplementation(
      async (_rootPath: string, parentPath: string | null, name: string) => {
        const path = parentPath ? `${parentPath}/${name}` : name;
        localEntries.set(path, {
          entryType: "directory",
          content: null,
          modifiedAtUnixMs: Date.now(),
        });
        return { path, entryType: "directory", message: `Created directory ${path}.` };
      },
    );
    createLocalServerFileMock.mockImplementation(
      async (_rootPath: string, path: string, content: string) => {
        localEntries.set(path, {
          entryType: "file",
          content,
          modifiedAtUnixMs: Date.now(),
        });
        return { path, entryType: "file", message: `Created file ${path}.` };
      },
    );
    updateLocalServerFileMock.mockImplementation(
      async (_rootPath: string, path: string, content: string) => {
        localEntries.set(path, {
          entryType: "file",
          content,
          modifiedAtUnixMs: Date.now(),
        });
        return { path, entryType: "file", message: `Saved file ${path}.` };
      },
    );
    uploadLocalServerFileMock.mockImplementation(
      async (_rootPath: string, targetPath: string | null, fileName: string) => {
        const path = targetPath ? `${targetPath}/${fileName}` : fileName;
        localEntries.set(path, {
          entryType: "file",
          content: "uploaded local file",
          modifiedAtUnixMs: Date.now(),
        });
        return { path, entryType: "file", message: `Uploaded file ${path}.` };
      },
    );
    deleteLocalServerPathMock.mockImplementation(async (_rootPath: string, path: string) => {
      const existing = localEntries.get(path);
      if (!existing) {
        throw new Error("Local file path not found.");
      }
      Array.from(localEntries.keys()).forEach((entryPath) => {
        if (entryPath === path || entryPath.startsWith(`${path}/`)) {
          localEntries.delete(entryPath);
        }
      });
      return {
        path,
        entryType: existing.entryType,
        message: `Deleted ${existing.entryType} ${path}.`,
      };
    });
    moveLocalServerPathMock.mockImplementation(
      async (_rootPath: string, sourcePath: string, destinationPath: string) => {
        const existing = localEntries.get(sourcePath);
        if (!existing) {
          throw new Error("Local file path not found.");
        }
        const movedEntries = Array.from(localEntries.entries()).filter(
          ([entryPath]) => entryPath === sourcePath || entryPath.startsWith(`${sourcePath}/`),
        );
        movedEntries.forEach(([entryPath, entry]) => {
          localEntries.delete(entryPath);
          const suffix = entryPath.slice(sourcePath.length);
          localEntries.set(`${destinationPath}${suffix}`, {
            ...entry,
            modifiedAtUnixMs: Date.now(),
          });
        });
        return {
          path: destinationPath,
          entryType: existing.entryType,
          message: `Moved ${existing.entryType} ${sourcePath} to ${destinationPath}.`,
        };
      },
    );
    archiveLocalServerPathMock.mockImplementation(
      async (_rootPath: string, sourcePath: string, destinationPath: string) => {
        const existing = localEntries.get(sourcePath);
        if (!existing) {
          throw new Error("Local file path not found.");
        }
        localEntries.set(destinationPath, {
          entryType: "file",
          content: JSON.stringify({ sourcePath }, null, 2),
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path: destinationPath,
          entryType: "file",
          message: `Archived ${existing.entryType} ${sourcePath} to ${destinationPath}.`,
        };
      },
    );
    extractLocalServerArchiveMock.mockImplementation(
      async (_rootPath: string, archivePath: string, destinationPath?: string | null) => {
        const existing = localEntries.get(archivePath);
        if (!existing || existing.entryType !== "file") {
          throw new Error("Requested archive path is not a file.");
        }
        const prefix = destinationPath ? `${destinationPath}/` : "";
        const restoredPath = `${prefix}cfg/restored.cfg`;
        if (destinationPath) {
          localEntries.set(destinationPath, {
            entryType: "directory",
            content: null,
            modifiedAtUnixMs: Date.now(),
          });
        }
        localEntries.set(`${prefix}cfg`, {
          entryType: "directory",
          content: null,
          modifiedAtUnixMs: Date.now(),
        });
        localEntries.set(restoredPath, {
          entryType: "file",
          content: "restored archive file",
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path: destinationPath ?? "",
          entryType: "directory",
          message: `Extracted archive ${archivePath} into ${destinationPath || "the current path"}.`,
        };
      },
    );

    render(
      <MemoryRouter initialEntries={["/servers/tf2-main"]}>
        <Routes>
          <Route path="/servers/:serverId" element={<ServerDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(readLocalServerDetailsMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/conf/tf2-main.json",
      );
    });
    await waitFor(() => {
      expect(readLocalServerFilesMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/servers/tf2-main",
        undefined,
      );
    });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Download server.cfg" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Download server.cfg" }));

    await waitFor(() => {
      expect(readLocalServerFileContentMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/servers/tf2-main",
        "server.cfg",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Downloaded file server.cfg.")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Move server.cfg" }));
    fireEvent.change(screen.getByLabelText("Move destination path"), {
      target: { value: "server-renamed.cfg" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Move Path" }));

    await waitFor(() => {
      expect(moveLocalServerPathMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/servers/tf2-main",
        "server.cfg",
        "server-renamed.cfg",
      );
    });
    await waitFor(() => {
      expect(screen.getAllByText("server-renamed.cfg").length).toBeGreaterThan(0);
    });

    fireEvent.change(screen.getByLabelText("Upload file"), {
      target: {
        files: [new File(["uploaded local file"], "uploaded-local.txt", { type: "text/plain" })],
      },
    });

    await waitFor(() => {
      expect(uploadLocalServerFileMock).toHaveBeenCalledTimes(1);
    });
    expect(uploadLocalServerFileMock.mock.calls[0]?.[0]).toBe(
      "/home/user/.alphagsm/servers/tf2-main",
    );
    expect(uploadLocalServerFileMock.mock.calls[0]?.[1]).toBe(null);
    expect(uploadLocalServerFileMock.mock.calls[0]?.[2]).toBe("uploaded-local.txt");
    await waitFor(() => {
      expect(screen.getAllByText("uploaded-local.txt").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Archive cfg" }));
    fireEvent.click(screen.getByRole("button", { name: "Create Archive" }));

    await waitFor(() => {
      expect(archiveLocalServerPathMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/servers/tf2-main",
        "cfg",
        "cfg.zip",
      );
    });
    await waitFor(() => {
      expect(screen.getAllByText("cfg.zip").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Extract cfg.zip" }));
    fireEvent.click(screen.getByRole("button", { name: "Extract Archive" }));

    await waitFor(() => {
      expect(extractLocalServerArchiveMock).toHaveBeenCalledWith(
        "/home/user/.alphagsm/servers/tf2-main",
        "cfg.zip",
        null,
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Extracted archive cfg.zip into the current path.")).toBeInTheDocument();
    });
  });

  it("clears a local custom banner while preserving SSH preferences saved after the detail page mounted", async () => {
    window.localStorage.setItem(
      "alphagsm.serverFleet.bannerOverrides",
      JSON.stringify({
        "tf2-main": {
          kind: "custom",
          imageDataUrl: "data:image/jpeg;base64,custom-banner",
          fileName: "ops-banner.jpg",
        },
      }),
    );

    readLocalServerDetailsMock.mockResolvedValue({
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
      ports: [{ host: 27015, container: 27015, protocol: "udp" }],
      backupFiles: [],
      backupProfiles: [],
      backupSchedule: [],
      modifiedAtUnixMs: 1777600000000,
      consoleSupported: true,
    });
    readLocalServerSettingsMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      settings: [],
    });
    readLocalServerFilesMock.mockResolvedValue({
      rootPath: "/home/user/.alphagsm/servers/tf2-main",
      currentPath: "",
      parentPath: null,
      entries: [],
    });
    readLocalServerModuleCommandsMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      commands: [],
    });
    readLocalServerModStateMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {},
      installed: [],
      lastApply: "success",
      errors: [],
    });

    render(
      <MemoryRouter initialEntries={["/servers/tf2-main"]}>
        <Routes>
          <Route path="/servers/:serverId" element={<ServerDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Custom banner: ops-banner.jpg")).toBeInTheDocument();
    });

    const sshKey = JSON.stringify(["ssh", "west", "new-game"]);
    window.localStorage.setItem("alphagsm.serverFleet.bannerOverrides", JSON.stringify({
      ...JSON.parse(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")!),
      [sshKey]: { kind: "preset", style: "teal" },
    }));

    const customization = screen.getByText("Customize banner");
    expect(customization.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(customization);
    fireEvent.click(screen.getByRole("button", { name: "Use Preset Art" }));

    await waitFor(() => {
      expect(screen.getByText("Restored preset banner art for tf2-main.")).toBeInTheDocument();
    });

    expect(screen.queryByText("Custom banner: ops-banner.jpg")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")).toContain(
      '"kind":"preset"',
    );
    expect(JSON.parse(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")!)[sshKey]).toEqual({ kind: "preset", style: "teal" });
  });

  it("loads hosted remote details and file listings through the remote API client", async () => {
    remoteApiState.configured = true;
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    const remoteEntries = new Map<
      string,
      {
        entryType: "file" | "directory";
        content: string | null;
        modifiedAtUnixMs: number;
      }
    >([
      [
        "cfg",
        { entryType: "directory", content: null, modifiedAtUnixMs: 1777602600000 },
      ],
      [
        "cs2.log",
        {
          entryType: "file",
          content: "[09:18:43] server heartbeat stable\n",
          modifiedAtUnixMs: 1777604280000,
        },
      ],
    ]);

    const listEntries = (relativePath?: string) => {
      const currentPath = relativePath ?? "";
      return Array.from(remoteEntries.entries())
        .filter(([entryPath]) => {
          const parts = entryPath.split("/");
          parts.pop();
          return parts.join("/") === currentPath;
        })
        .map(([entryPath, entry]) => ({
          name: entryPath.split("/").pop() ?? entryPath,
          path: entryPath,
          entryType: entry.entryType,
          sizeBytes: entry.entryType === "file" ? (entry.content ?? "").length : null,
          modifiedAtUnixMs: entry.modifiedAtUnixMs,
        }))
        .sort((left, right) => {
          if (left.entryType !== right.entryType) {
            return left.entryType === "directory" ? -1 : 1;
          }
          return left.name.localeCompare(right.name);
        });
    };

    readRemoteServerDetailsMock.mockResolvedValue({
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
        image: "ghcr.io/sectoralpha/runtime",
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
        modifiedAtUnixMs: 1777600000000,
        consoleSupported: false,
      },
    });
    listRemoteServerFilesMock.mockImplementation(async (_serverId: string, relativePath?: string) => ({
      rootPath: "/srv/remote-cs2-west-01",
      currentPath: relativePath ?? "",
      parentPath: !relativePath ? null : "",
      entries: listEntries(relativePath),
    }));
    readRemoteServerSettingsMock.mockResolvedValue({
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
      ],
    });
    readRemoteServerActivityMock.mockResolvedValue([
      {
        id: "remote-activity-1",
        actorName: "Sector Alpha Ops",
        action: "command.restart",
        target: "remote-cs2-west-01",
        summary: "Restarted the CS2 west operations shard after a content sync.",
        result: "success",
        occurredAt: "2026-05-15T19:00:00.000Z",
      },
    ]);
    readRemoteServerSchedulesMock.mockResolvedValue([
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
    ]);
    createRemoteServerScheduleMock.mockResolvedValue({
      id: "remote-schedule-2",
      name: "Match Shutdown Notice",
      action: "command",
      cadence: "Every Friday at 22:00 UTC",
      enabled: true,
      actorName: "Sector Alpha Ops",
      nextRunAt: "2026-05-17T12:00:00.000Z",
      lastRunAt: null,
      command: "say Match server rotating in 10 minutes",
    });
    setRemoteServerScheduleEnabledMock.mockResolvedValue({
      id: "remote-schedule-1",
      name: "Weekly Restart",
      action: "restart",
      cadence: "Every Sunday at 09:00 UTC",
      enabled: false,
      actorName: "Sector Alpha Ops",
      nextRunAt: "2026-05-17T09:00:00.000Z",
      lastRunAt: "2026-05-10T09:00:00.000Z",
      command: null,
    });
    deleteRemoteServerScheduleMock.mockResolvedValue({
      scheduleId: "remote-schedule-1",
      message: "Deleted schedule Weekly Restart.",
    });
    readRemoteServerModuleCommandsMock.mockResolvedValue({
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
    });
    readRemoteServerModStateMock.mockResolvedValue({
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
    });
    updateRemoteServerSettingMock.mockImplementation(
      async (_serverId: string, key: string, value: string) => ({
        serverId: "remote-cs2-west-01",
        canonicalKey: key,
        storageKey: `settings.${key}`,
        success: true,
        currentValue: value,
        displayValue: value,
      }),
    );
    runRemoteServerCommandMock.mockResolvedValue({
      command: "status",
      commandPreview: "alphagsm remote-cs2-west-01 status",
      success: true,
      exitCode: 0,
      stdout: "CS2 West Ops is running.\n",
      stderr: "",
    });
    runRemoteServerModuleCommandMock.mockResolvedValue({
      serverId: "remote-cs2-west-01",
      command: "mod",
      args: ["list"],
      success: true,
      exitCode: 0,
      stdout: "Desired mods: []\nInstalled mods: []\n",
      stderr: "",
    });
    removeRemoteServerDesiredModMock.mockResolvedValue({
      serverId: "remote-cs2-west-01",
      moduleId: "cs2server",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {
        curated: [{ requested_id: "metamod", resolved_id: "metamod.stable" }],
        url: [],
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
    });
    readRemoteServerFileContentMock.mockImplementation(async (_serverId: string, path: string) => {
      const entry = remoteEntries.get(path);
      if (!entry || entry.entryType !== "file") {
        throw new Error("Remote file path not found.");
      }

      return {
        name: path.split("/").pop() ?? path,
        path,
        content: entry.content,
        editable: true,
        sizeBytes: (entry.content ?? "").length,
        modifiedAtUnixMs: entry.modifiedAtUnixMs,
      };
    });
    createRemoteServerDirectoryMock.mockImplementation(
      async (_serverId: string, parentPath: string | null, name: string) => {
        const path = parentPath ? `${parentPath}/${name}` : name;
        remoteEntries.set(path, {
          entryType: "directory",
          content: null,
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path,
          entryType: "directory",
          message: `Created directory ${path}.`,
        };
      },
    );
    createRemoteServerFileMock.mockImplementation(
      async (_serverId: string, path: string, content: string) => {
        remoteEntries.set(path, {
          entryType: "file",
          content,
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path,
          entryType: "file",
          message: `Created file ${path}.`,
        };
      },
    );
    updateRemoteServerFileMock.mockImplementation(
      async (_serverId: string, path: string, content: string) => {
        remoteEntries.set(path, {
          entryType: "file",
          content,
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path,
          entryType: "file",
          message: `Saved file ${path}.`,
        };
      },
    );
    uploadRemoteServerFileMock.mockImplementation(
      async (_serverId: string, targetPath: string | null, file: File) => {
        const path = targetPath ? `${targetPath}/${file.name}` : file.name;
        remoteEntries.set(path, {
          entryType: "file",
          content: "uploaded file body",
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path,
          entryType: "file",
          message: `Uploaded file ${path}.`,
        };
      },
    );
    deleteRemoteServerPathMock.mockImplementation(async (_serverId: string, path: string) => {
      const existing = remoteEntries.get(path);
      if (!existing) {
        throw new Error("Remote file path not found.");
      }
      Array.from(remoteEntries.keys()).forEach((entryPath) => {
        if (entryPath === path || entryPath.startsWith(`${path}/`)) {
          remoteEntries.delete(entryPath);
        }
      });
      return {
        path,
        entryType: existing.entryType,
        message: `Deleted ${existing.entryType} ${path}.`,
      };
    });
    moveRemoteServerPathMock.mockImplementation(
      async (_serverId: string, sourcePath: string, destinationPath: string) => {
        const movedEntries = Array.from(remoteEntries.entries()).filter(
          ([entryPath]) => entryPath === sourcePath || entryPath.startsWith(`${sourcePath}/`),
        );
        const existing = remoteEntries.get(sourcePath);
        if (!existing) {
          throw new Error("Remote file path not found.");
        }
        movedEntries.forEach(([entryPath, entry]) => {
          remoteEntries.delete(entryPath);
          const suffix = entryPath.slice(sourcePath.length);
          remoteEntries.set(`${destinationPath}${suffix}`, {
            ...entry,
            modifiedAtUnixMs: Date.now(),
          });
        });
        return {
          path: destinationPath,
          entryType: existing.entryType,
          message: `Moved ${existing.entryType} ${sourcePath} to ${destinationPath}.`,
        };
      },
    );
    archiveRemoteServerPathMock.mockImplementation(
      async (_serverId: string, sourcePath: string, destinationPath: string) => {
        const existing = remoteEntries.get(sourcePath);
        if (!existing) {
          throw new Error("Remote file path not found.");
        }
        remoteEntries.set(destinationPath, {
          entryType: "file",
          content: JSON.stringify({ sourcePath }, null, 2),
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path: destinationPath,
          entryType: "file",
          message: `Archived ${existing.entryType} ${sourcePath} to ${destinationPath}.`,
        };
      },
    );
    extractRemoteServerArchiveMock.mockImplementation(
      async (_serverId: string, archivePath: string, destinationPath?: string | null) => {
        const existing = remoteEntries.get(archivePath);
        if (!existing || existing.entryType !== "file") {
          throw new Error("Requested archive path is not a file.");
        }
        const prefix = destinationPath ? `${destinationPath}/` : "";
        remoteEntries.set(`${prefix}cfg`, {
          entryType: "directory",
          content: null,
          modifiedAtUnixMs: Date.now(),
        });
        remoteEntries.set(`${prefix}cfg/restored-remote.cfg`, {
          entryType: "file",
          content: "restored remote archive file",
          modifiedAtUnixMs: Date.now(),
        });
        return {
          path: destinationPath ?? "",
          entryType: "directory",
          message: `Extracted archive ${archivePath} into ${destinationPath || "the current path"}.`,
        };
      },
    );

    render(
      <MemoryRouter initialEntries={["/servers/remote-cs2-west-01"]}>
        <Routes>
          <Route path="/servers/:serverId" element={<ServerDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(readRemoteServerDetailsMock).toHaveBeenCalledWith("remote-cs2-west-01");
    });
    await waitFor(() => {
      expect(listRemoteServerFilesMock).toHaveBeenCalledWith("remote-cs2-west-01", undefined);
    });
    await waitFor(() => {
      expect(readRemoteServerSettingsMock).toHaveBeenCalledWith("remote-cs2-west-01");
    });
    await waitFor(() => {
      expect(readRemoteServerActivityMock).toHaveBeenCalledWith("remote-cs2-west-01");
    });
    await waitFor(() => {
      expect(readRemoteServerSchedulesMock).toHaveBeenCalledWith("remote-cs2-west-01");
    });
    await waitFor(() => {
      expect(readRemoteServerModuleCommandsMock).toHaveBeenCalledWith("remote-cs2-west-01");
    });
    await waitFor(() => {
      expect(readRemoteServerModStateMock).toHaveBeenCalledWith("remote-cs2-west-01");
    });

    expect(readLocalServerDetailsMock).not.toHaveBeenCalled();
    expect(readLocalServerSettingsMock).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: "CS2 West Ops" })).toBeInTheDocument();
    });
    expect(screen.getByText(/node-west-01 · Remote controller/i)).toBeInTheDocument();
    expect(screen.getAllByText("cs2.log").length).toBeGreaterThan(0);
    expect(screen.getByText(/Hosted API proxy/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue("Sector Alpha CS2 West")).toBeInTheDocument();
    expect(screen.getAllByText(/metamod\.stable/i).length).toBeGreaterThan(0);
    expect(screen.getByText("cs2-admin-tools.zip")).toBeInTheDocument();
    expect(screen.getByText("Recent Activity")).toBeInTheDocument();
    expect(screen.getByText("Restarted the CS2 west operations shard after a content sync.")).toBeInTheDocument();
    expect(screen.getByText("Weekly Restart")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Schedule name"), {
      target: { value: "Match Shutdown Notice" },
    });
    fireEvent.change(screen.getByLabelText("Action"), {
      target: { value: "command" },
    });
    fireEvent.change(screen.getByLabelText("Cadence"), {
      target: { value: "Every Friday at 22:00 UTC" },
    });
    fireEvent.change(screen.getByLabelText("Command preview"), {
      target: { value: "say Match server rotating in 10 minutes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Schedule" }));

    await waitFor(() => {
      expect(createRemoteServerScheduleMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "Match Shutdown Notice",
        "command",
        "Every Friday at 22:00 UTC",
        "say Match server rotating in 10 minutes",
      );
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Disable" })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: "Disable" }));

    await waitFor(() => {
      expect(setRemoteServerScheduleEnabledMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "remote-schedule-1",
        false,
      );
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Delete Schedule" })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: "Delete Schedule" }));

    await waitFor(() => {
      expect(deleteRemoteServerScheduleMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "remote-schedule-1",
      );
    });

    fireEvent.change(screen.getByLabelText("hostname"), {
      target: { value: "Sector Alpha CS2 West Prime" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(updateRemoteServerSettingMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "hostname",
        "Sector Alpha CS2 West Prime",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Saved hostname.")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Status" }));

    await waitFor(() => {
      expect(runRemoteServerCommandMock).toHaveBeenCalledWith("remote-cs2-west-01", "status", {
        input: undefined,
        lines: undefined,
      });
    });
    await waitFor(() => {
      expect(screen.getByText(/CS2 West Ops is running\./i)).toBeInTheDocument();
    });
    expect(screen.getByText("node-west-01")).toBeInTheDocument();
    expect(screen.getByText("No additional allocation metadata recorded.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Download cs2.log" }));

    await waitFor(() => {
      expect(readRemoteServerFileContentMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "cs2.log",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Downloaded file cs2.log.")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Move cs2.log" }));
    fireEvent.change(screen.getByLabelText("Move destination path"), {
      target: { value: "cs2-renamed.log" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Move Path" }));

    await waitFor(() => {
      expect(moveRemoteServerPathMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "cs2.log",
        "cs2-renamed.log",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Moved file cs2.log to cs2-renamed.log.")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Archive cfg" }));
    fireEvent.click(screen.getByRole("button", { name: "Create Archive" }));

    await waitFor(() => {
      expect(archiveRemoteServerPathMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "cfg",
        "cfg.zip",
      );
    });
    await waitFor(() => {
      expect(screen.getAllByText("cfg.zip").length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole("button", { name: "Extract cfg.zip" }));
    fireEvent.click(screen.getByRole("button", { name: "Extract Archive" }));

    await waitFor(() => {
      expect(extractRemoteServerArchiveMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "cfg.zip",
        null,
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Extracted archive cfg.zip into the current path.")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "List Mods" }));

    await waitFor(() => {
      expect(runRemoteServerModuleCommandMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "mod",
        ["list"],
      );
    });
    await waitFor(() => {
      expect(screen.getByText(/Desired mods:\s*\[\]/i, { selector: "pre" })).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove desired mod https://mods.example/cs2-admin-tools.zip",
      }),
    );

    await waitFor(() => {
      expect(removeRemoteServerDesiredModMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "url",
        0,
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Removed https://mods.example/cs2-admin-tools.zip.")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Directory name"), {
      target: { value: "scripts" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Directory" }));

    await waitFor(() => {
      expect(createRemoteServerDirectoryMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        null,
        "scripts",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Created directory scripts.")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getAllByText("scripts").length).toBeGreaterThan(0);
    });

    fireEvent.change(screen.getByLabelText("File name"), {
      target: { value: "notes.txt" },
    });
    fireEvent.change(screen.getByLabelText("Initial content"), {
      target: { value: "alpha notes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create File" }));

    await waitFor(() => {
      expect(createRemoteServerFileMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "notes.txt",
        "alpha notes",
      );
    });
    await waitFor(() => {
      expect(readRemoteServerFileContentMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "notes.txt",
      );
    });
    await waitFor(() => {
      expect(screen.getByLabelText("File contents")).toHaveValue("alpha notes");
    });

    fireEvent.change(screen.getByLabelText("File contents"), {
      target: { value: "alpha notes updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save File" }));

    await waitFor(() => {
      expect(updateRemoteServerFileMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "notes.txt",
        "alpha notes updated",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Saved file notes.txt.")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Upload file"), {
      target: {
        files: [new File(["uploaded file body"], "uploaded.txt", { type: "text/plain" })],
      },
    });

    await waitFor(() => {
      expect(uploadRemoteServerFileMock).toHaveBeenCalledTimes(1);
    });
    expect(uploadRemoteServerFileMock.mock.calls[0]?.[0]).toBe("remote-cs2-west-01");
    expect(uploadRemoteServerFileMock.mock.calls[0]?.[1]).toBe(null);
    expect(uploadRemoteServerFileMock.mock.calls[0]?.[2]?.name).toBe("uploaded.txt");
    await waitFor(() => {
      expect(screen.getAllByText("uploaded.txt").length).toBeGreaterThan(0);
    });
    expect(screen.getByRole("button", { name: "Delete uploaded.txt" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete uploaded.txt" }));

    await waitFor(() => {
      expect(deleteRemoteServerPathMock).toHaveBeenCalledWith(
        "remote-cs2-west-01",
        "uploaded.txt",
      );
    });
    await waitFor(() => {
      expect(screen.getByText("Deleted file uploaded.txt.")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.queryAllByText("uploaded.txt")).toHaveLength(0);
    });
  }, 15_000);

  it("prompts for session sign-in before resolving hosted remote details", () => {
    remoteApiState.configured = true;
    remoteAccessState.controllerConfigured = true;

    render(
      <MemoryRouter initialEntries={["/servers/remote-cs2-west-01"]}>
        <Routes>
          <Route path="/servers/:serverId" element={<ServerDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Sign In For Remote Server Details" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Session & Auth" })).toHaveAttribute(
      "href",
      "/session",
    );
    expect(screen.queryByRole("heading", { name: "Server record not found" })).not.toBeInTheDocument();
  });

  it("explains controller permission limits for restricted remote actions", async () => {
    remoteApiState.configured = true;
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;

    readRemoteServerDetailsMock.mockResolvedValue({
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
        canManageFiles: false,
        canRunCommands: false,
        canEditSettings: false,
        canManageMods: false,
        canConnectConsole: false,
        canViewActivity: false,
        canManageSchedules: false,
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
        image: "ghcr.io/sectoralpha/runtime",
        networkMode: "overlay",
        stopMode: null,
        version: "1.40.2.3",
        primaryPort: 27015,
        queryPort: 27016,
        mounts: [],
        ports: [],
        backupFiles: [],
        backupProfiles: [],
        backupSchedule: [],
        modifiedAtUnixMs: 1777604280000,
        consoleSupported: true,
      },
    });
    listRemoteServerFilesMock.mockResolvedValue({
      rootPath: "/srv/remote-cs2-west-01",
      currentPath: "",
      parentPath: null,
      entries: [],
    });
    readRemoteServerSettingsMock.mockResolvedValue([]);
    readRemoteServerActivityMock.mockResolvedValue([]);
    readRemoteServerSchedulesMock.mockResolvedValue([]);
    readRemoteServerModuleCommandsMock.mockResolvedValue({
      serverId: "remote-cs2-west-01",
      moduleId: "cs2server",
      commands: [],
    });
    readRemoteServerModStateMock.mockResolvedValue({
      serverId: "remote-cs2-west-01",
      moduleId: "cs2server",
      supportsMod: true,
      enabled: true,
      autoapply: true,
      desired: {
        curated: [],
        url: [],
        gamebanana: [],
        moddb: [],
        workshop: [],
      },
      installed: [],
      lastApply: "success",
      errors: [],
    });

    render(
      <MemoryRouter initialEntries={["/servers/remote-cs2-west-01"]}>
        <Routes>
          <Route path="/servers/:serverId" element={<ServerDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: "CS2 West Ops" })).toBeInTheDocument();
    });

    expect(screen.getByText(/This authenticated account cannot access activity history and automation controls for this server\./i)).toBeInTheDocument();
    expect(screen.getByText(/Remote console access is unavailable for this account on this server\./i)).toBeInTheDocument();
    expect(screen.getByText(/Remote command execution is unavailable for this account on this server\./i)).toBeInTheDocument();
    expect(screen.getByText(/Remote settings editing is unavailable for this account on this server\./i)).toBeInTheDocument();
    expect(screen.getByText(/This account can view the remote file surface but cannot create, edit, move, archive, or delete files\./i)).toBeInTheDocument();
    expect(screen.getByText(/Remote mod management is unavailable for this account on this server\./i)).toBeInTheDocument();
    expect(screen.getByText(/Remote module commands are unavailable for this account on this server\./i)).toBeInTheDocument();
  });
});
