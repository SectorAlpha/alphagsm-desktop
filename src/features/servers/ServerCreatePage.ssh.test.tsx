import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Link, MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerCreatePage } from "./ServerCreatePage";
import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import { saveSetupDraft } from "../setup/setupDraft";
import type { SshFleetState } from "../nodes/useSshFleet";

const mocks = vi.hoisted(() => ({
  native: true,
  catalog: vi.fn(),
  create: vi.fn(),
  setup: vi.fn(),
  localCreate: vi.fn(),
  localCatalog: vi.fn(),
  localEnvironment: vi.fn(),
  listen: vi.fn(),
  fleet: {} as SshFleetState,
  folderRoot: null as string | null,
}));
vi.mock("../../platform/runtime", () => ({
  isTauriRuntime: () => mocks.native,
}));
vi.mock("../nodes/useSshFleet", () => ({ useSshFleet: () => mocks.fleet }));
vi.mock("../nodes/sshNodes", () => ({
  listSshGameModules: mocks.catalog,
  createSshServerStreaming: mocks.create,
  setupSshServerStreaming: mocks.setup,
}));
vi.mock("../local/useLocalEnvironment", () => ({
  useLocalEnvironment: mocks.localEnvironment,
}));
vi.mock("../local/api", () => ({
  JOB_LINE_EVENT: "job:line",
  JOB_FINISH_EVENT: "job:finish",
  createLocalServerStreaming: mocks.localCreate,
  listLocalGameModules: mocks.localCatalog,
  installLocalAlphaGsm: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("./installationFolders", async (original) => ({
  ...await original<typeof import("./installationFolders")>(),
  getInstallationFolder: vi.fn(async (nodeId: string | null) => ({ folder: mocks.folderRoot ?? `/${nodeId ?? "local"}/servers` })),
  saveInstallationFolder: vi.fn(async (_node: string | null, folder: string) => ({ folder })),
  chooseInstallationFolder: vi.fn(async () => null),
}));
type Handler = (event: { payload: Record<string, unknown> }) => void;
let handlers: Map<string, Set<Handler>>;
function emit(name: string, payload: Record<string, unknown>) {
  for (const h of [...(handlers.get(name) ?? [])]) h({ payload });
}
const game = (id: string, supported = true) => ({
  id,
  displayName: id === "tf2" ? "Team Fortress 2" : id,
  namespace: null,
  aliases: [],
  supported,
  disabledReason: supported ? null : "Not available",
});
function view(search = "?target=ssh&nodeId=west") {
  return render(
    <MemoryRouter initialEntries={[`/servers/create${search}`]}>
      <Link to="/servers/create?target=ssh&nodeId=east">Switch east route</Link>
      <ServerCreatePage />
    </MemoryRouter>,
  );
}
async function chooseAndSubmit() {
  fireEvent.change(screen.getByLabelText("Server name"), {
    target: { value: "new-game" },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Team Fortress 2/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^(Download & set up|Register only)$/ }));
}
beforeEach(() => {
  handlers = new Map();
  streamingJobRegistry.clearHistory();
  localStorage.clear();
  mocks.native = true;
  mocks.folderRoot = null;
  for (const mock of [
    mocks.catalog,
    mocks.create,
    mocks.setup,
    mocks.localCreate,
    mocks.localCatalog,
    mocks.localEnvironment,
    mocks.listen,
  ])
    mock.mockReset();
  mocks.fleet = {
    available: true,
    nodes: [
      {
        id: "west",
        name: "West machine",
        user: "ops",
        host: "west.example",
        port: 22,
      },
      {
        id: "east",
        name: "East machine",
        user: "ops",
        host: "east.example",
        port: 22,
      },
    ] as SshFleetState["nodes"],
    inventoryByNode: {
      west: { servers: [], loading: false, error: null },
      east: { servers: [], loading: false, error: null },
    },
    loading: false,
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    retryNode: vi.fn().mockResolvedValue(undefined),
    saveNode: vi.fn(),
    suspendNode: vi.fn(),
    removeNode: vi.fn(),
  };
  mocks.catalog.mockResolvedValue([game("tf2"), game("disabled", false)]);
  mocks.create.mockImplementation(async (id: string) => id);
  mocks.setup.mockImplementation(async (id: string) => id);
  mocks.listen.mockImplementation(async (name: string, handler: Handler) => {
    const set = handlers.get(name) ?? new Set();
    set.add(handler);
    handlers.set(name, set);
    return () => set.delete(handler);
  });
  mocks.localEnvironment.mockReturnValue({
    status: "error",
    environment: null,
    error: "Local discovery failed",
    refresh: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  for (const j of streamingJobRegistry.getSnapshot().activeJobs)
    emit("job:finish", { jobId: j.id, exitCode: 1 });
  streamingJobRegistry.clearHistory();
});

describe("SSH creation", () => {
  it.each([true, false])("retries a partially registered create in its original folder after reopening (override=%s)", async (override) => {
    mocks.folderRoot = "/original/games";
    const first = view("?target=ssh&nodeId=west&module=tf2");
    fireEvent.change(await screen.findByLabelText("Server name"), { target: { value: "Friday night" } });
    await screen.findByLabelText("Selected installation folder");
    const expectedFolder = override ? "/chosen/friday" : "/original/games/friday-night";
    if (override) {
      fireEvent.click(screen.getByRole("checkbox", { name: "Use a different folder for this server" }));
      fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: expectedFolder } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const jobId = mocks.create.mock.calls[0][0];
    mocks.fleet.inventoryByNode.west.servers.push({ nodeId: "west", serverId: "friday-night" });
    act(() => emit("job:finish", { jobId, exitCode: 1 }));
    await screen.findByRole("button", { name: "Retry setup" });
    first.unmount();
    mocks.folderRoot = "/changed/default";
    view("?target=ssh&nodeId=west&module=tf2");
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    fireEvent.click(retry);
    await waitFor(() => expect(mocks.setup).toHaveBeenCalledWith(expect.any(String), "west", "friday-night", expectedFolder));
    expect(streamingJobRegistry.getSnapshot().jobs.find((job) => job.id === jobId)?.install).toMatchObject({ installDirectory: expectedFolder });
  });

  it("blocks recovered failed creates when their original folder is missing", async () => {
    const started = streamingJobRegistry.startJob("create", "friday-night", "Friday", async (id) => id,
      { transport: "ssh", nodeId: "west" }, { moduleId: "tf2", runSetup: true })!;
    await act(async () => { await started.completion; });
    act(() => emit("job:finish", { jobId: started.jobId, exitCode: 1 }));
    saveSetupDraft({ destination: "ssh:west", moduleId: "tf2", desiredName: "Friday", instanceId: "friday-night", step: "download", operationId: started.jobId });
    mocks.fleet.inventoryByNode.west.servers.push({ nodeId: "west", serverId: "friday-night" });
    view("?target=ssh&nodeId=west&module=tf2");
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(mocks.setup).not.toHaveBeenCalled();
    expect(screen.getByText(/original installation folder.*unavailable/i)).toBeInTheDocument();
  });
  it("previews the remote default and sends an exact override only for the new server", async () => {
    view("?target=ssh&nodeId=west&module=tf2");
    fireEvent.change(await screen.findByLabelText("Server name"), { target: { value: "Friday night" } });
    await waitFor(() => expect(screen.getByLabelText("Selected installation folder")).toHaveTextContent("/west/servers/friday-night"));
    expect(screen.queryByRole("button", { name: /Browse.*folder/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a different folder for this server" }));
    fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: "/srv/friday" } });
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.any(String), "west", "friday-night", "tf2", true, "/srv/friday"));
  });
  it("downloads the requested game from the catalog on the exact submitted machine", async () => {
    view("?target=ssh&nodeId=west&module=tf2");
    const download = await screen.findByRole("button", { name: "Download & set up" });
    await waitFor(() => expect(download).toBeEnabled());
    expect(screen.getByLabelText("Instance ID")).toHaveValue("tf2");
    fireEvent.click(download);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.any(String), "west", "tf2", "tf2", true, "/west/servers/tf2"));
    expect(mocks.localCreate).not.toHaveBeenCalled();
  });

  it("revalidates a deep linked module after switching destinations", async () => {
    mocks.catalog.mockImplementation(async (id: string) => [game("tf2", id === "west"), game("other")]);
    view("?target=ssh&nodeId=west&module=tf2");
    await waitFor(() => expect(screen.getByRole("button", { name: "Download & set up" })).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Where to install"), { target: { value: "ssh:east" } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/not available/i);
    expect(screen.getByRole("button", { name: "Download & set up" })).toBeDisabled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("preselects a saved node and loads its catalog without local discovery or sign-in", async () => {
    view();
    expect(
      await screen.findByRole("button", { name: /Team Fortress 2/ }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Where to install")).toHaveValue("ssh:west");
    expect(mocks.catalog).toHaveBeenCalledWith("west");
    expect(mocks.localEnvironment).not.toHaveBeenCalled();
    expect(mocks.localCatalog).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: /disabled.*Not available/ }),
    ).toBeDisabled();
  });
  it.each(["?target=controller&module=tf2", "?nodeId=west&module=tf2"])(
    "requires a new destination for an incomplete or unsupported install link %s",
    async (search) => {
      view(search);
      expect(await screen.findByRole("alert")).toHaveTextContent(/choose where to install/i);
      expect(screen.queryByRole("button", { name: "Download & set up" })).toBeNull();
      expect(mocks.localEnvironment).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText("Where to install"), { target: { value: "ssh:west" } });
      await waitFor(() => expect(screen.getByRole("button", { name: "Download & set up" })).toBeEnabled());
    },
  );

  it.each(["?target=ssh", "?target=ssh&nodeId=deleted"])(
    "keeps unavailable SSH destination %s instead of falling back locally",
    async (search) => {
      view(search);
      expect(
        await screen.findByText(/SSH destination is unavailable/),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Download & set up" }),
      ).toBeDisabled();
      expect(mocks.localEnvironment).not.toHaveBeenCalled();
      expect(mocks.catalog).not.toHaveBeenCalled();
    },
  );
  it("discards a late catalog after destination changes and requires a fresh supported selection", async () => {
    let resolveWest: (value: ReturnType<typeof game>[]) => void = () => {};
    mocks.catalog.mockImplementation((id: string) =>
      id === "west"
        ? new Promise((resolve) => {
            resolveWest = resolve;
          })
        : Promise.resolve([game("east-game")]),
    );
    view();
    await waitFor(() => expect(mocks.catalog).toHaveBeenCalledWith("west"));
    fireEvent.change(screen.getByLabelText("Where to install"), {
      target: { value: "ssh:east" },
    });
    await screen.findByRole("button", { name: /east-game/ });
    await act(async () => resolveWest([game("stale-west")]));
    expect(
      screen.queryByRole("button", { name: /stale-west/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Selected game: None")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download & set up" }));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("captures the submitted target and settings, blocks immediate duplicate submits and waits for terminal events", async () => {
    view();
    await screen.findByRole("button", { name: /Team Fortress 2/ });
    fireEvent.change(screen.getByLabelText("Initial banner style"), {
      target: { value: "teal" },
    });
    await chooseAndSubmit();
    const form = screen
      .getByRole("button", { name: "Creating..." })
      .closest("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const id = mocks.create.mock.calls[0][0];
    expect(mocks.create).toHaveBeenCalledWith(
      id,
      "west",
      "new-game",
      "tf2",
      true,
      "/west/servers/new-game",
    );
    for (const label of [
      "Where to install",
      "Server name",
      "Filter games",
      "Initial banner style",
    ])
      expect(screen.getByLabelText(label)).toBeDisabled();
    expect(screen.getByRole("button", { name: "Creating..." })).toBeDisabled();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute(
      "aria-valuenow",
    );
    act(() =>
      emit("job:line", {
        jobId: id,
        line: "Downloading 40%",
        stream: "stdout",
      }),
    );
    act(() => emit("job:finish", { jobId: "unrelated", exitCode: 0 }));
    expect(
      screen.queryByRole("link", { name: "Open server" }),
    ).not.toBeInTheDocument();
    act(() => emit("job:finish", { jobId: id, exitCode: 0 }));
    expect(
      await screen.findByRole("link", { name: "Open server" }),
    ).toHaveAttribute("href", "/nodes/ssh/west/servers/new-game");
    expect(
      JSON.parse(localStorage.getItem("alphagsm.serverFleet.bannerOverrides")!)[
        JSON.stringify(["ssh", "west", "new-game"])
      ],
    ).toEqual({ kind: "preset", style: "teal" });
    expect(streamingJobRegistry.getSnapshot().history[0]).toMatchObject({
      status: "completed",
      target: { transport: "ssh", nodeId: "west", nodeName: "West machine" },
    });
  });
  it("persists the captured banner after the create page is left before completion", async () => {
    const rendered = view();
    await screen.findByRole("button", { name: /Team Fortress 2/ });
    fireEvent.change(screen.getByLabelText("Initial banner style"), {
      target: { value: "teal" },
    });
    await chooseAndSubmit();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const id = mocks.create.mock.calls[0][0];
    rendered.unmount();
    act(() => emit("job:finish", { jobId: id, exitCode: 0 }));
    expect(
      JSON.parse(
        localStorage.getItem("alphagsm.serverFleet.bannerOverrides") ?? "{}",
      )[JSON.stringify(["ssh", "west", "new-game"])],
    ).toEqual({ kind: "preset", style: "teal" });
  });

  it("persists a banner when terminal success arrives before native acceptance returns", async () => {
    mocks.create.mockImplementation(async (id: string) => {
      emit("job:finish", { jobId: id, exitCode: 0 });
      return id;
    });
    view();
    await chooseAndSubmit();
    await waitFor(() =>
      expect(
        localStorage.getItem("alphagsm.serverFleet.bannerOverrides"),
      ).toContain("new-game"),
    );
  });

  it("keeps a deleted selected machine unavailable while local discovery could work", async () => {
    view();
    fireEvent.click(
      await screen.findByRole("button", { name: /Team Fortress 2/ }),
    );
    mocks.fleet.nodes = [];
    fireEvent.change(screen.getByLabelText("Server name"), {
      target: { value: "new-game" },
    });
    expect(
      screen.getByText(/SSH destination is unavailable/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Download & set up" }),
    ).toBeDisabled();
    fireEvent.submit(
      screen.getByRole("button", { name: "Download & set up" }).closest("form")!,
    );
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.localEnvironment).not.toHaveBeenCalled();
  });

  it("submits register only without changing the default behavior of other submissions", async () => {
    view();
    await screen.findByRole("button", { name: /Team Fortress 2/ });
    fireEvent.click(screen.getByRole("checkbox", { name: /Register only/ }));
    await chooseAndSubmit();
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith(
        expect.any(String),
        "west",
        "new-game",
        "tf2",
        false,
        "/west/servers/new-game",
      ),
    );
  });

  it("keeps one primary submit before a bounded large catalog", async () => {
    mocks.catalog.mockResolvedValue(
      Array.from({ length: 248 }, (_, index) => game(`game-${index}`)),
    );
    view();
    const catalog = await screen.findByRole("list", {
      name: "Supported game modules",
    });
    await waitFor(() =>
      expect(within(catalog).getAllByRole("button")).toHaveLength(24),
    );
    const submit = screen.getByRole("button", { name: "Download & set up" });
    expect(
      submit.compareDocumentPosition(catalog) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more games" }));
    expect(within(catalog).getAllByRole("button")).toHaveLength(48);
  });

  it("reports a refreshed empty inventory after failure and never automatically reruns create", async () => {
    view();
    await chooseAndSubmit();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const id = mocks.create.mock.calls[0][0];
    act(() => emit("job:finish", { jobId: id, exitCode: 1 }));
    expect(
      await screen.findByText(
        "No registered server was found in the refreshed machine inventory.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Retry setup" }),
    ).not.toBeInTheDocument();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("keeps job completion observable if saving a visual preference fails", async () => {
    view();
    await chooseAndSubmit();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const original = Storage.prototype.setItem;
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === "alphagsm.serverFleet.bannerOverrides")
          throw new Error("Storage is full");
        original.call(this, key, value);
      });
    const id = mocks.create.mock.calls[0][0];
    try {
      act(() =>
        expect(() =>
          emit("job:finish", { jobId: id, exitCode: 0 }),
        ).not.toThrow(),
      );
    } finally {
      spy.mockRestore();
    }
    expect(
      await screen.findByRole("link", { name: "Open server" }),
    ).toBeInTheDocument();
  });

  it("keeps selected game visible and featured when search hides its card", async () => {
    mocks.catalog.mockResolvedValue([game("tf2"), game("rust")]);
    view();
    fireEvent.click(
      await screen.findByRole("button", { name: /Team Fortress 2/ }),
    );
    fireEvent.change(screen.getByLabelText("Filter games"), {
      target: { value: "rust" },
    });
    expect(
      screen.getByText("Selected game: Team Fortress 2 (tf2)"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Team Fortress 2 banner" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "rust banner" }),
    ).not.toBeInTheDocument();
  });
  it("offers setup only for a partial registered server after failure without rerunning create", async () => {
    view();
    await chooseAndSubmit();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const id = mocks.create.mock.calls[0][0];
    act(() => {
      emit("job:line", {
        jobId: id,
        line: "Steam download failed",
        stream: "stderr",
      });
      emit("job:finish", { jobId: id, exitCode: 1 });
    });
    expect(await screen.findByText("Steam download failed", { selector: "pre" })).toBeInTheDocument();
    mocks.fleet.inventoryByNode.west = {
      servers: [{ nodeId: "west", serverId: "new-game" }],
      loading: false,
      error: null,
    };
    fireEvent.change(screen.getByLabelText("Server name"), {
      target: { value: "edited-after-failure" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Retry setup" }));
    await waitFor(() =>
      expect(mocks.setup).toHaveBeenCalledWith(
        expect.any(String),
        "west",
        "new-game",
        "/west/servers/new-game",
      ),
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(streamingJobRegistry.getSnapshot().activeJobs[0]).toMatchObject({
      command: "setup",
      serverId: "new-game",
      target: { nodeId: "west" },
    });
  });
  it("allocates a separate instance when the friendly name is already registered", async () => {
    mocks.fleet.inventoryByNode.west.servers = [
      { nodeId: "west", serverId: "new-game" },
    ];
    view();
    await chooseAndSubmit();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.any(String), "west", "new-game-2", "tf2", true, "/west/servers/new-game-2"));
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it.each(["local", "ssh-fleet"])(
    "never invokes native catalog, discovery or submission for %s preview",
    async (scenario) => {
      view(
        scenario === "local"
          ? "?scenario=local"
          : "?target=ssh&nodeId=west&scenario=ssh-fleet",
      );
      expect(
        screen.getByRole("button", { name: "Download & set up" }),
      ).toBeDisabled();
      expect(mocks.localEnvironment).not.toHaveBeenCalled();
      expect(mocks.catalog).not.toHaveBeenCalled();
      expect(screen.getByText(/Preview only/)).toBeInTheDocument();
    },
  );
  it("cannot invoke native SSH from a browser even with a saved destination", async () => {
    mocks.native = false;
    view();
    expect(screen.queryByRole("button", { name: "Download & set up" })).not.toBeInTheDocument();
    expect(mocks.catalog).not.toHaveBeenCalled();
    expect(mocks.localEnvironment).not.toHaveBeenCalled();
  });
});

vi.mock("../setup/deviceState", () => ({ queueDeviceState: vi.fn(), persistDeviceState: vi.fn(async () => undefined) }));
