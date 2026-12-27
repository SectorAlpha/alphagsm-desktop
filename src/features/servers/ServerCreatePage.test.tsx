import "@testing-library/jest-dom/vitest";
import { getModuleArtwork } from "./moduleArtwork";
import placeholderArt from "../../assets/module-art/server-placeholder-grid.svg";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GamesPage } from "./GamesPage";
import { ServerCreatePage } from "./ServerCreatePage";
import * as setupApi from "../setup/setupApi";
import { windowsSupportMissing, windowsSupportNotRequired } from "../setup/windowsTerrariaTestFixtures";

afterEach(cleanup);

const {
  listLocalGameModulesMock,
  createLocalServerMock,
  installLocalAlphaGsmMock,
  refreshMock,
  environmentState,
} = vi.hoisted(() => ({
  listLocalGameModulesMock: vi.fn(),
  createLocalServerMock: vi.fn(),
  installLocalAlphaGsmMock: vi.fn(),
  refreshMock: vi.fn().mockResolvedValue(undefined),
  environmentState: {
    supported: true,
    alphagsmInstalled: true,
    configAccessible: true,
    dockerAvailable: true,
    runtimeBackend: "docker",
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
    servers: [],
  },
}));

vi.mock("../local/useLocalEnvironment", () => ({
  useLocalEnvironment: () => ({
    status: "ready",
    environment: environmentState,
    error: null,
    refresh: refreshMock,
  }),
}));

const inspectLocalSetupMock = vi.hoisted(() => vi.fn());
const inspectGameRequirementsMock = vi.hoisted(() => vi.fn());
const inspectWindowsSupportMock = vi.hoisted(() => vi.fn());
vi.mock("../setup/windowsTerrariaApi", () => ({ inspectWindowsTerrariaSetup: inspectWindowsSupportMock, installWindowsTerrariaPrerequisite: vi.fn() }));
beforeEach(() => inspectWindowsSupportMock.mockResolvedValue(windowsSupportNotRequired));
vi.mock("../setup/gameRequirementsApi", () => ({ inspectLocalGameRequirements: inspectGameRequirementsMock }));
beforeEach(() => inspectGameRequirementsMock.mockImplementation(async (moduleId: string) => ({ moduleId, requirementsKnown: false, fields: [], unsupportedInputs: [], requiresManualSetup: false, agreement: null, directoryRequiresPort: false })));
beforeEach(() => inspectLocalSetupMock.mockImplementation(async (moduleId: string) => ({ moduleId, checks: [{ id: "host", state: "ready", message: "Ready" }] })));
vi.mock("./installationFolders", async (original) => ({
  ...await original<typeof import("./installationFolders")>(),
  getInstallationFolder: vi.fn(async () => ({ folder: "/home/player/AlphaGSM/servers" })),
  saveInstallationFolder: vi.fn(async (_node: string | null, folder: string) => ({ folder })),
  chooseInstallationFolder: vi.fn(async () => null),
}));
const bridgeHandlers = vi.hoisted(() => new Map<string, (event: { payload: Record<string, unknown> }) => void>());
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("../nodes/useSshFleet", () => ({ useSshFleet: () => ({ nodes: [], inventoryByNode: {}, loading: false, error: null }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, handler: (event: { payload: Record<string, unknown> }) => void) => { bridgeHandlers.set(name, handler); return () => bridgeHandlers.delete(name); } }));

vi.mock("../local/api", () => ({
  JOB_LINE_EVENT: "job:line", JOB_FINISH_EVENT: "job:finish",
  createLocalServerStreaming: async (jobId: string, serverId: string, moduleId: string, runSetup: boolean, eulaAccepted?: boolean, setupValues?: Record<string, unknown>, installDirectory?: string) => {
    const result = await (installDirectory !== undefined ? createLocalServerMock(serverId, moduleId, runSetup, eulaAccepted ?? false, setupValues, installDirectory) : setupValues && Object.keys(setupValues).length ? createLocalServerMock(serverId, moduleId, runSetup, eulaAccepted ?? false, setupValues) : eulaAccepted ? createLocalServerMock(serverId, moduleId, runSetup, true) : createLocalServerMock(serverId, moduleId, runSetup));
    for (const line of String(result.stdout).split("\n")) bridgeHandlers.get("job:line")?.({ payload: { jobId, line, stream: "stdout" } });
    bridgeHandlers.get("job:finish")?.({ payload: { jobId, exitCode: result.exitCode, ...(result.cancelled ? { cancelled: true } : {}) } });
    return jobId;
  },
  listLocalGameModules: listLocalGameModulesMock,
  createLocalServer: createLocalServerMock,
  installLocalAlphaGsm: installLocalAlphaGsmMock,
  inspectLocalSetup: inspectLocalSetupMock,
}));

describe("ServerCreatePage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.assign(environmentState, {
      supported: true,
      alphagsmInstalled: true,
      configAccessible: true,
      dockerAvailable: true,
      runtimeBackend: "docker",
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
      servers: [],
    });
    listLocalGameModulesMock.mockReset();
    createLocalServerMock.mockReset();
    installLocalAlphaGsmMock.mockReset();
    refreshMock.mockClear();
  });

  it("failed not-set-up create offers Retry setup and leads with the reason and next step", async () => {
    listLocalGameModulesMock.mockResolvedValue([{ id: "tf2", displayName: "Team Fortress 2", namespace: null, aliases: [], supported: true, disabledReason: null }]);
    createLocalServerMock.mockImplementation(async () => {
      Object.assign(environmentState, { servers: [{ id: "friday-night", path: "/test/conf/friday-night.json" }] });
      return { stdout: "Error running command\n'exe_name'", exitCode: 3 };
    });
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Server name"), { target: { value: "Friday night" } });
    await screen.findByLabelText("Selected installation folder");
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    expect(await screen.findByRole("button", { name: "Retry setup" })).toBeInTheDocument();
    const banner = await waitFor(() => {
      const found = screen.getAllByRole("alert").find((entry) => entry.classList.contains("status-banner"));
      expect(found).toBeDefined();
      return found!;
    });
    expect(banner).toHaveTextContent("This server isn't set up yet.");
    expect(banner).toHaveTextContent("Run Download & set up first.");
  });

  it("cancelled setup is neutral and still offers Retry setup and Open server", async () => {
    listLocalGameModulesMock.mockResolvedValue([{ id: "tf2", displayName: "Team Fortress 2", namespace: null, aliases: [], supported: true, disabledReason: null }]);
    createLocalServerMock.mockImplementation(async () => {
      Object.assign(environmentState, { servers: [{ id: "friday-night", path: "/test/conf/friday-night.json" }] });
      return { stdout: "Downloading server files", exitCode: null, cancelled: true };
    });
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Server name"), { target: { value: "Friday night" } });
    await screen.findByLabelText("Selected installation folder");
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    expect(await screen.findByRole("button", { name: "Retry setup" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open server" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("status").some((entry) => /Setup cancelled/.test(entry.textContent ?? ""))).toBe(true));
    expect(screen.queryByText(/Setup failed/)).not.toBeInTheDocument();
    expect(screen.queryAllByRole("alert").filter((entry) => entry.classList.contains("status-banner"))).toHaveLength(0);
  });

  it.each([true, false])("retries local failed new creates in the captured folder (override=%s)", async (override) => {
    listLocalGameModulesMock.mockResolvedValue([{ id: "tf2", displayName: "Team Fortress 2", namespace: null, aliases: [], supported: true, disabledReason: null }]);
    createLocalServerMock.mockImplementation(async () => {
      Object.assign(environmentState, { servers: [{ id: "friday-night", path: "/test/conf/friday-night.json" }] });
      return { stdout: "Folder configuration failed", exitCode: 1 };
    });
    const retrySetup = vi.spyOn(setupApi, "setupLocalServerStreaming").mockImplementation(async (jobId) => {
      bridgeHandlers.get("job:finish")?.({ payload: { jobId, exitCode: 0 } });
      return jobId;
    });
    try {
      render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
      fireEvent.change(await screen.findByLabelText("Server name"), { target: { value: "Friday night" } });
      await screen.findByLabelText("Selected installation folder");
      const expectedFolder = override ? "/chosen/local-friday" : "/home/player/AlphaGSM/servers/friday-night";
      if (override) {
        fireEvent.click(screen.getByRole("checkbox", { name: "Use a different folder for this server" }));
        fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: expectedFolder } });
      }
      fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
      fireEvent.click(await screen.findByRole("button", { name: "Retry setup" }));
      await waitFor(() => expect(retrySetup).toHaveBeenCalledWith(expect.any(String), "friday-night", false, undefined, undefined, expectedFolder));
      expect(createLocalServerMock).toHaveBeenCalledTimes(1);
    } finally { retrySetup.mockRestore(); }
  });

  it("blocks invalid installation overrides even when the form is submitted directly", async () => {
    listLocalGameModulesMock.mockResolvedValue([{ id: "tf2", displayName: "Team Fortress 2", namespace: null, aliases: [], supported: true, disabledReason: null }]);
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Server name"), { target: { value: "Friday night" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "Use a different folder for this server" }));
    fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: "relative-folder" } });
    const install = screen.getByRole("button", { name: "Download & set up" });
    expect(install).toBeDisabled();
    fireEvent.submit(install.closest("form")!);
    expect(createLocalServerMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Selected installation folder")).toHaveTextContent("relative-folder");
  });

  it("offers Windows support during Terraria installation review without blocking the game download", async () => {
    listLocalGameModulesMock.mockResolvedValue([{id:"terraria.vanilla",displayName:"Terraria",namespace:"terraria",aliases:[],supported:true,disabledReason:null}]);
    inspectWindowsSupportMock.mockResolvedValue(windowsSupportMissing);
    render(<MemoryRouter initialEntries={["/servers/create?module=terraria.vanilla"]}><ServerCreatePage /></MemoryRouter>);
    expect(await screen.findByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"})).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Server name"),{target:{value:"Friday Terraria"}});
    await waitFor(()=>expect(screen.getByRole("button",{name:"Download & set up"})).toBeEnabled());
  });

  it("uses the generic installation folder without requiring a module-specific port", async () => {
    listLocalGameModulesMock.mockResolvedValue([{ id: "terraria.vanilla", displayName: "Terraria", namespace: "terraria", aliases: [], supported: true, disabledReason: null }]);
    inspectGameRequirementsMock.mockResolvedValue({ moduleId: "terraria.vanilla", requirementsKnown: false, requiresManualSetup: false, directoryRequiresPort: true, agreement: null, unsupportedInputs: ["url"], fields: [
      { key: "port", label: "Game port", description: "Game listener", valueType: "integer", required: false },
      { key: "directory", label: "Installation folder", description: "Install location", valueType: "string", required: false },
    ] });
    createLocalServerMock.mockResolvedValue({ success: true, exitCode: 0, stdout: "Installed", stderr: "" });
    render(<MemoryRouter initialEntries={["/servers/create?module=terraria.vanilla"]}><ServerCreatePage /></MemoryRouter>);
    await screen.findByLabelText("Game port");
    expect(screen.queryByRole("textbox", { name: "Installation folder" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Use a different folder for this server" }));
    fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: "/tmp/private-game-folder" } });
    fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday Terraria" } });
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await waitFor(() => expect(createLocalServerMock).toHaveBeenCalledWith("friday-terraria", "terraria.vanilla", true, false, undefined, "/tmp/private-game-folder"));
    expect(JSON.parse(localStorage.getItem("alphagsm.guidedSetupDrafts")!).drafts.local.installDirectory).toBe("/tmp/private-game-folder");
    expect(JSON.stringify(window.localStorage)).not.toContain('"port":7788');
  });

  it("uses a required game-specific folder before the generic folder choice", async () => {
    listLocalGameModulesMock.mockResolvedValue([{ id: "tf2", displayName: "Team Fortress 2", namespace: null, aliases: [], supported: true, disabledReason: null }]);
    inspectGameRequirementsMock.mockResolvedValue({ moduleId: "tf2", requirementsKnown: true, requiresManualSetup: false, directoryRequiresPort: false, agreement: null, unsupportedInputs: [], fields: [
      { key: "directory", label: "Required game folder", description: "Required by this game", valueType: "string", required: true },
    ] });
    createLocalServerMock.mockResolvedValue({ stdout: "Installed", exitCode: 0 });
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Required game folder"), { target: { value: "/game/required-folder" } });
    fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday night" } });
    await waitFor(() => expect(screen.getByLabelText("Selected installation folder")).toHaveTextContent("/game/required-folder"));
    expect(screen.queryByRole("checkbox", { name: /Use a different folder/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await waitFor(() => expect(createLocalServerMock).toHaveBeenCalledWith("friday-night", "tf2", true, false, { directory: "/game/required-folder" }, "/game/required-folder"));
  });

  it("loads modules and creates a server with setup enabled", async () => {
    listLocalGameModulesMock.mockResolvedValue([
      {
        id: "tf2",
        displayName: "Team Fortress 2",
        namespace: null,
        aliases: ["tf"],
        supported: true,
        disabledReason: null,
      },
      {
        id: "ark.ascended",
        displayName: "Ark / Ascended",
        namespace: "ark",
        aliases: [],
        supported: false,
        disabledReason: "Disabled for testing",
      },
    ]);
    createLocalServerMock.mockResolvedValue({
      serverId: "tf2-main",
      moduleId: "tf2",
      setupRequested: true,
      success: true,
      exitCode: 0,
      commandPreview: "/workspace/AlphaGSM/alphagsm tf2-main create tf2 setup --noask",
      stdout: "Created server tf2-main\n",
      stderr: "",
    });

    render(
      <MemoryRouter initialEntries={["/servers/create"]}>
        <Routes>
          <Route path="/servers/create" element={<ServerCreatePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(listLocalGameModulesMock).toHaveBeenCalledTimes(1);
    });

    const gameArt = screen.getByRole("region", { name: "Team Fortress 2 banner" });
    expect(gameArt.querySelector(".games-art > img")).toHaveAttribute("src", getModuleArtwork({ id: "tf2", namespace: null }).src);
    expect(within(gameArt).getByText("Sector Alpha contributors")).toBeInTheDocument();
    expect(within(gameArt).getByText("GPL-3.0-or-later")).toBeInTheDocument();
    expect(gameArt.querySelector("img[src*=tf2-logo]")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Server name"), {
      target: { value: "tf2-main" },
    });
    fireEvent.change(screen.getByLabelText("Initial banner style"), {
      target: { value: "teal" },
    });
    fireEvent.click(screen.getByRole("button", { name: /team fortress 2/i }));
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));

    await waitFor(() => {
      expect(createLocalServerMock).toHaveBeenCalledWith("tf2-main", "tf2", true, false, undefined, "/home/player/AlphaGSM/servers/tf2-main");
    });

    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Created server tf2-main", { selector: "pre" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open server/i })).toHaveAttribute(
      "href",
      "/servers/tf2-main?source=local",
    );
    expect(screen.getByRole("link", { name: "View in activity" })).toHaveAttribute("href", expect.stringContaining("/jobs#activity-"));
    const overrides = JSON.parse(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")!);
    expect(overrides[JSON.stringify(["local", "tf2-main"])]).toEqual({ kind: "preset", style: "teal" });
    expect(screen.getByRole("button", { name: /ark \/ ascended/i })).toBeDisabled();
  });

  it("shows initials and placeholder art when a module has no official logo", async () => {
    listLocalGameModulesMock.mockResolvedValue([
      {
        id: "ops.placeholder",
        displayName: "Ops Sandbox",
        namespace: null,
        aliases: [],
        supported: true,
        disabledReason: null,
      },
    ]);

    render(
      <MemoryRouter initialEntries={["/servers/create"]}>
        <Routes>
          <Route path="/servers/create" element={<ServerCreatePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(listLocalGameModulesMock).toHaveBeenCalledTimes(1);
    });

    const banner = screen.getByRole("region", { name: /ops sandbox banner/i });
    expect(banner.querySelector("img")).toHaveAttribute("src", placeholderArt);
    expect(banner.querySelector("img")).toHaveAttribute("alt", "");
    expect(within(banner).getByRole("heading", { name: "Ops Sandbox" })).toBeInTheDocument();
    expect(screen.queryByText(/Logo via/i)).not.toBeInTheDocument();
  });

  it("finds native modules by their game titles and preserves the destination's raw IDs and support flags", async () => {
    const modules = [
      { id: "teamfortress2", displayName: "Teamfortress2", supported: true },
      { id: "counterstrike2", displayName: "Counterstrike2", supported: true },
      { id: "l4d2server", displayName: "L4d2", supported: false },
    ];
    listLocalGameModulesMock.mockResolvedValue(modules.map((item) => ({ ...item, namespace: null, aliases: [], disabledReason: null })));
    render(<MemoryRouter initialEntries={["/games?q=Team+Fortress"]}><GamesPage /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: "Team Fortress 2" })).toHaveAttribute("href", "/servers/create?module=teamfortress2");
    const search = screen.getByRole("searchbox", { name: "Search games" });
    fireEvent.change(search, { target: { value: "Counter-Strike" } });
    expect(screen.getByRole("link", { name: "Counter-Strike 2" })).toHaveAttribute("href", "/servers/create?module=counterstrike2");
    fireEvent.change(search, { target: { value: "Left 4 Dead" } });
    expect(screen.getByText("Left 4 Dead 2", { selector: ".games-card-title" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Left 4 Dead 2" })).toBeNull();
  });

  it("keeps the real game catalog when Docker is missing and leads the operator to setup", async () => {
    Object.assign(environmentState, { runtimeBackend: "docker", dockerAvailable: false });
    listLocalGameModulesMock.mockResolvedValue([
      { id: "fixture.game", displayName: "The Fixture Game", aliases: [], namespace: null, supported: true, disabledReason: null },
    ]);
    render(<MemoryRouter initialEntries={["/games"]}><GamesPage /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: "The Fixture Game" })).toHaveAttribute("href", "/setup?game=fixture.game");
    expect(screen.getByText(/uses Docker/i)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Team Fortress 2" })).not.toBeInTheDocument();
  });

  it("blocks a Docker-dependent download, including submit events, and supports explicit registration", async () => {
    Object.assign(environmentState, { runtimeBackend: "docker", dockerAvailable: false });
    listLocalGameModulesMock.mockResolvedValue([
      { id: "tf2", displayName: "Team Fortress 2", aliases: [], namespace: null, supported: true, disabledReason: null },
    ]);
    createLocalServerMock.mockResolvedValue({ stdout: "Registered", exitCode: 0 });
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    await screen.findByRole("heading", { name: "Team Fortress 2" });
    const download = screen.getByRole("button", { name: "Download & set up" });
    expect(download).toBeDisabled();
    expect(screen.getByRole("link", { name: "Set up this computer" })).toHaveAttribute("href", "/setup?game=tf2");
    fireEvent.submit(download.closest("form")!);
    expect(createLocalServerMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Advanced options"));
    fireEvent.click(screen.getByRole("checkbox", { name: /Register only/ }));
    fireEvent.click(screen.getByRole("button", { name: "Register only" }));
    await waitFor(() => expect(createLocalServerMock).toHaveBeenCalledWith("tf2", "tf2", false, false, undefined, "/home/player/AlphaGSM/servers/tf2"));
  });

  it("blocks local create and catalog access in an unsupported environment", () => {
    Object.assign(environmentState, { supported: false });
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    const download = screen.getByRole("button", { name: "Download & set up" });
    fireEvent.submit(download.closest("form")!);
    expect(download).toBeDisabled();
    expect(listLocalGameModulesMock).not.toHaveBeenCalled();
    expect(createLocalServerMock).not.toHaveBeenCalled();
  });

  it("sends a missing local installation to guided setup with the selected game", () => {
    Object.assign(environmentState, { alphagsmInstalled: false, alphagsmRoot: null });
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);

    expect(screen.getByRole("link", { name: "Set up this computer" })).toHaveAttribute("href", "/setup?game=tf2");
    expect(screen.getByRole("button", { name: "Download & set up" })).toBeDisabled();
    expect(listLocalGameModulesMock).not.toHaveBeenCalled();
    expect(installLocalAlphaGsmMock).not.toHaveBeenCalled();
  });
});


describe("guided setup choices", () => {
  beforeEach(() => { Object.assign(environmentState, { supported: true, alphagsmInstalled: true, configAccessible: true, dockerAvailable: true, runtimeBackend: "docker", issues: [], servers: [] }); });
  it("restores a friendly name and stable technical ID after leaving the review", async () => {
    localStorage.clear();
    listLocalGameModulesMock.mockResolvedValue([{ id: "tf2", displayName: "Team Fortress 2", aliases: [], namespace: null, supported: true, disabledReason: null }]);
    const first = render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    await screen.findByRole("heading", { name: "Team Fortress 2" });
    fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday night" } });
    expect(screen.getByLabelText("Instance ID")).toHaveValue("friday-night");
    first.unmount();
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByLabelText("Server name")).toHaveValue("Friday night"));
    expect(screen.getByLabelText("Instance ID")).toHaveValue("friday-night");
    expect(screen.getByRole("navigation", { name: "Game setup progress" })).toHaveTextContent("Start & join");
  });
  it("does not create on an old destination after leaving during the readiness check", async () => {
    localStorage.clear();
    let finish!: (report: unknown) => void;
    inspectLocalSetupMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    listLocalGameModulesMock.mockResolvedValue([{ id: "tf2", displayName: "Team Fortress 2", aliases: [], namespace: null, supported: true, disabledReason: null }]);
    createLocalServerMock.mockClear();
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}>
      <Link to="/servers/create?target=ssh&nodeId=deleted&module=tf2">Change computer</Link><ServerCreatePage />
    </MemoryRouter>);
    await screen.findByRole("heading", { name: "Team Fortress 2" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Download & set up" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Checking computer..." })).toBeDisabled());
    fireEvent.click(screen.getByRole("link", { name: "Change computer" }));
    await act(async () => finish({ moduleId: "tf2", checks: [{ id: "host", state: "ready", message: "Ready" }] }));
    expect(createLocalServerMock).not.toHaveBeenCalled();
  });
  it.each(["minecraft.vanilla", "minecraft.custom"])("requires a fresh explicit %s agreement without saving acceptance", async (moduleId) => {
    localStorage.clear();
    listLocalGameModulesMock.mockResolvedValue([{ id: moduleId, displayName: "Minecraft", aliases: [], namespace: "minecraft", supported: true, disabledReason: null }]);
    createLocalServerMock.mockClear();
    createLocalServerMock.mockResolvedValue({ stdout: "Installed", exitCode: 0 });
    render(<MemoryRouter initialEntries={[`/servers/create?module=${moduleId}`]}><ServerCreatePage /></MemoryRouter>);
    await screen.findByRole("checkbox", { name: "I have read and accept the Minecraft EULA." });
    fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday night" } });
    expect(screen.getByRole("button", { name: "Download & set up" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "I have read and accept the Minecraft EULA." }));
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await waitFor(() => expect(createLocalServerMock).toHaveBeenCalledWith("friday-night", moduleId, true, true, undefined, "/home/player/AlphaGSM/servers/friday-night"));
    expect(localStorage.getItem("alphagsm.guidedSetupDrafts")).not.toContain("eula");
  });
  it("clears consent when choosing another canonical game and when returning to the first one", async () => {
    localStorage.clear();
    createLocalServerMock.mockClear();
    listLocalGameModulesMock.mockResolvedValue([
      { id: "minecraft.vanilla", displayName: "Vanilla choice", aliases: [], namespace: "minecraft", supported: true, disabledReason: null },
      { id: "minecraft.custom", displayName: "Custom choice", aliases: [], namespace: "minecraft", supported: true, disabledReason: null },
    ]);
    createLocalServerMock.mockResolvedValue({ stdout: "Installed", exitCode: 0 });
    render(<MemoryRouter initialEntries={["/servers/create"]}><ServerCreatePage /></MemoryRouter>);
    const consent = await screen.findByRole("checkbox", { name: "I have read and accept the Minecraft EULA." });
    fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday night" } });
    fireEvent.click(consent);
    expect(consent).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Custom choice/ }));
    await waitFor(() => expect(consent).not.toBeChecked());
    expect(screen.getByRole("button", { name: "Download & set up" })).toBeDisabled();
    fireEvent.click(consent);
    expect(consent).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /Vanilla choice/ }));
    await waitFor(() => expect(consent).not.toBeChecked());
    expect(screen.getByRole("button", { name: "Download & set up" })).toBeDisabled();
    expect(createLocalServerMock).not.toHaveBeenCalled();
    fireEvent.click(consent);
    await waitFor(() => expect(screen.getByRole("button", { name: "Download & set up" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await waitFor(() => expect(createLocalServerMock).toHaveBeenCalledWith("friday-night", "minecraft.vanilla", true, true, undefined, "/home/player/AlphaGSM/servers/friday-night"));
  });
  it("requires fresh consent after a failed custom Minecraft download before retrying", async () => {
    localStorage.clear();
    createLocalServerMock.mockClear();
    listLocalGameModulesMock.mockResolvedValue([{ id: "minecraft.custom", displayName: "Minecraft", aliases: [], namespace: "minecraft", supported: true, disabledReason: null }]);
    createLocalServerMock.mockImplementation(async () => {
      Object.assign(environmentState, { servers: [{ id: "friday-night", path: "/test/conf/friday-night.json" }] });
      return { stdout: "Download failed", exitCode: 1 };
    });
    render(<MemoryRouter initialEntries={["/servers/create?module=minecraft.custom"]}><ServerCreatePage /></MemoryRouter>);
    const consent = await screen.findByRole("checkbox", { name: "I have read and accept the Minecraft EULA." });
    fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday night" } });
    fireEvent.click(consent);
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await waitFor(() => expect(consent).not.toBeChecked());
    expect(retry).toBeDisabled();
    fireEvent.click(consent);
    await waitFor(() => expect(retry).toBeEnabled());
  });
  it("keeps a partial installation's game and options fixed until starting a new server", async () => {
    localStorage.clear();
    createLocalServerMock.mockClear();
    listLocalGameModulesMock.mockResolvedValue([
      { id: "minecraft.custom", displayName: "Custom choice", aliases: [], namespace: "minecraft", supported: true, disabledReason: null },
      { id: "tf2", displayName: "Other game", aliases: [], namespace: null, supported: true, disabledReason: null },
    ]);
    inspectGameRequirementsMock.mockImplementation(async (moduleId: string) => ({ moduleId, requirementsKnown: false, requiresManualSetup: false, directoryRequiresPort: false, agreement: null, unsupportedInputs: [], fields: [
      { key: "port", label: "Game port", description: "Listener", valueType: "integer", required: false },
    ] }));
    createLocalServerMock.mockImplementation(async () => {
      Object.assign(environmentState, { servers: [{ id: "friday-night", path: "/test/conf/friday-night.json" }] });
      return { stdout: "Download failed", exitCode: 1 };
    });
    const retrySetup = vi.spyOn(setupApi, "setupLocalServerStreaming").mockImplementation(async (jobId) => {
      bridgeHandlers.get("job:finish")?.({ payload: { jobId, exitCode: 0 } });
      return jobId;
    });
    try {
      render(<MemoryRouter initialEntries={["/servers/create"]}><ServerCreatePage /></MemoryRouter>);
      fireEvent.change(await screen.findByLabelText("Game port"), { target: { value: "25570" } });
      fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday night" } });
      fireEvent.click(screen.getByRole("checkbox", { name: "I have read and accept the Minecraft EULA." }));
      fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
      const retry = await screen.findByRole("button", { name: "Retry setup" });
      const other = screen.getByRole("button", { name: /Other game/ });
      expect(other).toBeDisabled();
      fireEvent.click(other);
      expect(other).toHaveAttribute("aria-pressed", "false");
      expect(screen.getByLabelText("Game port")).toHaveValue(25570);
      expect(screen.getByRole("checkbox", { name: /Register only/ })).toBeDisabled();
      await waitFor(() => expect(screen.getByRole("checkbox", { name: "I have read and accept the Minecraft EULA." })).not.toBeChecked());
      fireEvent.click(screen.getByRole("checkbox", { name: "I have read and accept the Minecraft EULA." }));
      await waitFor(() => expect(retry).toBeEnabled());
      fireEvent.click(retry);
      await waitFor(() => expect(retrySetup).toHaveBeenCalledWith(expect.any(String), "friday-night", true, { port: 25570 }, undefined, "/home/player/AlphaGSM/servers/friday-night"));
      fireEvent.click(await screen.findByRole("button", { name: "Start a new server" }));
      await waitFor(() => expect(screen.getByRole("button", { name: /Other game/ })).toBeEnabled());
      expect(screen.getByLabelText("Server name")).toHaveValue("");
      fireEvent.click(screen.getByRole("button", { name: /Other game/ }));
      expect(screen.getByRole("button", { name: /Other game/ })).toHaveAttribute("aria-pressed", "true");
      expect(retrySetup).toHaveBeenCalledTimes(1);
    } finally {
      retrySetup.mockRestore();
    }
  });
  it("keeps game choice editable when preflight fails before any server operation", async () => {
    localStorage.clear();
    createLocalServerMock.mockClear();
    listLocalGameModulesMock.mockResolvedValue([
      { id: "ops.first", displayName: "First choice", aliases: [], namespace: null, supported: true, disabledReason: null },
      { id: "ops.second", displayName: "Second choice", aliases: [], namespace: null, supported: true, disabledReason: null },
    ]);
    inspectLocalSetupMock.mockResolvedValueOnce({ moduleId: "ops.first", checks: [{ id: "backend", state: "needsUser", message: "The selected runtime needs attention." }] });
    render(<MemoryRouter initialEntries={["/servers/create"]}><ServerCreatePage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("Server name"), { target: { value: "Friday night" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Download & set up" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await screen.findByText("The selected runtime needs attention.");
    const second = screen.getByRole("button", { name: /Second choice/ });
    expect(second).toBeEnabled();
    fireEvent.click(second);
    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(createLocalServerMock).not.toHaveBeenCalled();
  });
  it("submits the exact machine ID for a unique reported alias, only once", async () => {
    localStorage.clear();
    listLocalGameModulesMock.mockResolvedValue([{ id: "machine.tf2", displayName: "Team Fortress 2", aliases: ["tf2"], namespace: null, supported: true, disabledReason: null }]);
    createLocalServerMock.mockClear();
    createLocalServerMock.mockResolvedValue({ stdout: "Installed", exitCode: 0 });
    render(<MemoryRouter initialEntries={["/servers/create?module=tf2"]}><ServerCreatePage /></MemoryRouter>);
    await screen.findByRole("heading", { name: "Team Fortress 2" });
    fireEvent.change(screen.getByLabelText("Server name"), { target: { value: "Friday night" } });
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    fireEvent.click(screen.getByRole("button", { name: /Download & set up|Checking computer/ }));
    await waitFor(() => expect(createLocalServerMock).toHaveBeenCalledWith("friday-night", "machine.tf2", true, false, undefined, "/home/player/AlphaGSM/servers/friday-night"));
    expect(createLocalServerMock).toHaveBeenCalledTimes(1);
  });
});

vi.mock("../setup/deviceState", () => ({ queueDeviceState: vi.fn(), persistDeviceState: vi.fn(async () => undefined) }));
