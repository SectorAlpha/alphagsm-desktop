import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SshNode } from "../../domain/models";
import type { LocalEnvironmentState } from "../local/useLocalEnvironment";
import { saveSetupDraft } from "../setup/setupDraft";
import { ServersPage } from "./ServersPage";
import { persistServerBannerOverrides, SERVER_BANNER_OVERRIDE_STORAGE_KEY } from "./serverVisuals";

const mocks = vi.hoisted(() => ({
  telemetry: vi.fn(), local: vi.fn(), remoteAccess: vi.fn(), nodes: vi.fn(), servers: vi.fn(), remoteServers: vi.fn(), refresh: vi.fn(), desktop: vi.fn(),
}));
vi.mock("./serverTelemetry", () => ({ inspectServerTelemetry: mocks.telemetry }));
vi.mock("../local/useLocalEnvironment", () => ({ useLocalEnvironment: mocks.local }));
vi.mock("../../platform/useRemoteAccessState", () => ({ useRemoteAccessState: mocks.remoteAccess }));
vi.mock("../nodes/sshNodes", () => ({ listSshNodes: mocks.nodes, listSshNodeServers: mocks.servers }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: mocks.desktop }));
vi.mock("../../platform/remoteApi", () => ({ getRemoteApiClient: () => ({ listServers: mocks.remoteServers }) }));
afterEach(cleanup);

const nodes: SshNode[] = [
  { id: "west/one", name: "West Ops", host: "west.example", user: "ops", port: 22, identityFile: null, jump: null, remoteBin: "alphagsm", remoteDataPath: ".alphagsm/conf", remoteApiPort: null },
  { id: "east two", name: "East Ops", host: "east.example", user: "ops", port: 22, identityFile: null, jump: null, remoteBin: "alphagsm", remoteDataPath: ".alphagsm/conf", remoteApiPort: null },
];
function missingInstall(): LocalEnvironmentState {
  const config = { scope: "user" as const, path: "", exists: false, contents: "", readError: null };
  return { status: "ready", error: null, refresh: mocks.refresh, environment: {
    supported: true, alphagsmInstalled: false, configAccessible: false, dockerAvailable: false, runtimeBackend: "unknown", issues: [], alphagsmRoot: null,
    systemConfig: { ...config, scope: "system" }, userConfig: config, serverDataPath: "", servers: [],
  } };
}
function renderPage(path = "/servers") { return render(<MemoryRouter initialEntries={[path]}><ServersPage /></MemoryRouter>); }
function sshCards() { return screen.getAllByRole("heading", { name: "tf2-main" }).map((heading) => heading.closest("article")!); }

describe("SSH fleet on ServersPage", () => {
  beforeEach(() => {

    window.localStorage.clear();
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.telemetry.mockResolvedValue({ state: "unavailable", playerCount: null, maxPlayers: null, map: null, checkedAt: 123, error: "Could not check server" });
    mocks.desktop.mockReturnValue(true);
    mocks.local.mockReturnValue(missingInstall());
    mocks.refresh.mockResolvedValue(undefined);
    mocks.remoteAccess.mockReturnValue({ controllerConfigured: true, remoteAuthAvailable: true, sessionReady: true, enabled: false });
    mocks.nodes.mockResolvedValue(nodes);
    mocks.servers.mockImplementation((nodeId: string) => Promise.resolve([{ nodeId, serverId: "tf2-main" }]));
    mocks.remoteServers.mockResolvedValue([{ id: "controller-server", name: "Controller server", status: "running", location: "remote", runtimeBackend: "docker", updatedAt: "2026-11-13" }]);
  });

  it("offers guided computer setup when a desktop has no local runtime", async () => {
    renderPage("/?scenario=local-missing-install");
    expect(await screen.findByRole("link", { name: "Set up this computer" }))
      .toHaveAttribute("href", "/setup?scenario=local-missing-install");
    expect(screen.getByRole("link", { name: "Download a game server" })).toHaveAttribute("href", "/games?scenario=local-missing-install");
  });

  it("keeps the resume link in the same layout while local inventory arrives", async () => {
    mocks.nodes.mockResolvedValue([]);
    mocks.local.mockReturnValue({ status: "loading", environment: null, error: null, refresh: mocks.refresh });
    saveSetupDraft({ destination: "local", moduleId: "tf2", desiredName: "Friday night", instanceId: "friday-night", step: "join" });
    const { rerender } = renderPage("/");
    const resume = screen.getByRole("link", { name: "Continue setup" });
    const initialLayout = resume.closest(".server-library")!.className;

    const discovered = missingInstall();
    discovered.environment!.servers = [{ id: "friday-night", path: "/conf/friday-night.json" }];
    mocks.local.mockReturnValue(discovered);
    rerender(<MemoryRouter initialEntries={["/"]}><ServersPage /></MemoryRouter>);

    await screen.findByRole("link", { name: "Open server friday-night on This machine" });
    expect(screen.getByRole("link", { name: "Continue setup" })).toBe(resume);
    expect(resume.closest(".server-library")!.className).toBe(initialLayout);
  });

  it("opens the Library and filters same-ID servers by their machine", async () => {
    const local = missingInstall();
    local.environment!.servers = [{ id: "tf2-main", path: "/conf/tf2-main.json" }];
    mocks.local.mockReturnValue(local);
    mocks.remoteAccess.mockReturnValue({ controllerConfigured: true, sessionReady: true, enabled: true });
    mocks.remoteServers.mockResolvedValue([{ id: "tf2-main", name: "Friday night", location: "remote", status: "running", runtimeBackend: "docker" }]);
    renderPage("/");
    expect(screen.getByRole("heading", { name: "Server Library" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Download a game server" })).toHaveAttribute("href", "/games");
    // All four source inventories must settle before checking their order.
    await screen.findByText("4 of 4 servers", {}, { timeout: 5_000 });
    expect(screen.getAllByRole("link", { name: /open server/i }).map((link) => link.getAttribute("href"))).toEqual([
      "/servers/tf2-main?source=controller", "/servers/tf2-main?source=local", "/nodes/ssh/west%2Fone/servers/tf2-main", "/nodes/ssh/east%20two/servers/tf2-main",
    ]);
    const localCard = screen.getByRole("link", { name: "Open server tf2-main on This machine" }).closest("article")!;
    const controllerCard = screen.getByRole("link", { name: "Open server Friday night on Remote controller" }).closest("article")!;
    fireEvent.change(within(localCard).getByLabelText("Banner style"), { target: { value: "amber" } });
    expect(within(controllerCard).getByLabelText("Banner style")).toHaveValue("default");
    expect(JSON.parse(localStorage.getItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY)!)[JSON.stringify(["local", "tf2-main"])]).toEqual({ kind: "preset", style: "amber" });
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("combobox", { name: "Machine" }), { target: { value: "ssh:east two" } });
    expect(screen.getByText("1 of 4 servers")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open server/i })).toHaveAttribute("href", "/nodes/ssh/east%20two/servers/tf2-main");
  });

  it("shows SSH inventory despite local discovery failure and controller sign-out with distinct encoded routes", async () => {
    mocks.local.mockReturnValue({ status: "error", environment: null, error: "Local discovery failed.", refresh: mocks.refresh });
    renderPage();
    await waitFor(() => expect(screen.getAllByRole("heading", { name: "tf2-main" })).toHaveLength(2));
    expect(screen.getByText("Local discovery failed.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sign In For Remote Fleet Access" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /open server/i }).map((link) => link.getAttribute("href"))).toEqual([
      "/nodes/ssh/west%2Fone/servers/tf2-main", "/nodes/ssh/east%20two/servers/tf2-main",
    ]);
    expect(screen.getByText("2 of 2 servers")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Machine" })).toHaveValue("all");
    await waitFor(() => expect(screen.getAllByText("Unavailable", { selector: ".library-status" })).toHaveLength(2));
    expect(mocks.remoteServers).not.toHaveBeenCalled();
  });

  it("includes missing-install SSH inventory in totals and searches raw IDs, machine names and host addresses", async () => {
    renderPage();
    await screen.findByRole("heading", { name: "Server Library" });
    await waitFor(() => expect(screen.getByText("2 of 2 servers")).toBeInTheDocument());
    expect(screen.getByRole("option", { name: "East Ops" })).toBeInTheDocument();
    const search = screen.getByRole("searchbox", { name: "Search servers" });
    for (const query of ["WEST OPS", "WEST.EXAMPLE"]) {
      fireEvent.change(search, { target: { value: query } });
      expect(screen.getAllByRole("link", { name: /open server/i })).toHaveLength(1);
      expect(screen.getByRole("link", { name: /open server/i })).toHaveAttribute("href", "/nodes/ssh/west%2Fone/servers/tf2-main");
      expect(screen.getByText("1 of 2 servers")).toBeInTheDocument();
    }
    fireEvent.change(search, { target: { value: "TF2-MAIN" } });
    expect(screen.getAllByRole("link", { name: /open server/i })).toHaveLength(2);
  });

  it("keeps equal-ID SSH banners isolated from each other and bare local overrides", async () => {
    const westKey = JSON.stringify(["ssh", "west/one", "tf2-main"]);
    const eastKey = JSON.stringify(["ssh", "east two", "tf2-main"]);
    window.localStorage.setItem("alphagsm.serverFleet.bannerOverrides", JSON.stringify({
      "tf2-main": { kind: "custom", imageDataUrl: "data:image/png;base64,local", fileName: "local.png" },
      [westKey]: { kind: "custom", imageDataUrl: "data:image/png;base64,west", fileName: "west.png" },
    }));
    renderPage();
    await waitFor(() => expect(sshCards()).toHaveLength(2));
    const [west, east] = sshCards();
    expect(within(west).getByAltText("Custom banner for tf2-main.")).toHaveAttribute("src", "data:image/png;base64,west");
    expect(within(east).queryByText(/Custom banner override active/)).not.toBeInTheDocument();
    fireEvent.change(within(east).getByLabelText("Banner style"), { target: { value: "teal" } });
    const stored = JSON.parse(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")!);
    expect(stored[eastKey]).toEqual({ kind: "preset", style: "teal" });
    expect(stored[westKey].fileName).toBe("west.png");
    expect(stored["tf2-main"].fileName).toBe("local.png");
  });

  it("shows background SSH banner preferences while mounted and preserves them when another card is customized", async () => {
    const westKey = JSON.stringify(["ssh", "west/one", "tf2-main"]);
    const eastKey = JSON.stringify(["ssh", "east two", "tf2-main"]);
    const rendered = renderPage();
    await waitFor(() => expect(sshCards()).toHaveLength(2));

    act(() => persistServerBannerOverrides({ [eastKey]: { kind: "preset", style: "teal" } }));
    await waitFor(() => expect(within(sshCards()[1]).getByLabelText("Banner style")).toHaveValue("teal"));
    expect(within(sshCards()[0]).getByLabelText("Banner style")).toHaveValue("default");
    fireEvent.change(within(sshCards()[0]).getByLabelText("Banner style"), { target: { value: "crimson" } });

    rendered.unmount();
    renderPage();
    await waitFor(() => expect(sshCards()).toHaveLength(2));
    expect(within(sshCards()[1]).getByLabelText("Banner style")).toHaveValue("teal");
    expect(within(sshCards()[0]).getByLabelText("Banner style")).toHaveValue("crimson");
    expect(JSON.parse(localStorage.getItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY)!)).toEqual({
      [eastKey]: { kind: "preset", style: "teal" }, [westKey]: { kind: "preset", style: "crimson" },
    });
  });

  it("merges customizations with current storage even before an external change is observed", async () => {
    const eastKey = JSON.stringify(["ssh", "east two", "tf2-main"]);
    const rendered = renderPage();
    await waitFor(() => expect(sshCards()).toHaveLength(2));

    localStorage.setItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY, JSON.stringify({
      [eastKey]: { kind: "preset", style: "amber" },
      "tf2-main": { kind: "preset", style: "slate" },
    }));
    expect(within(sshCards()[1]).getByLabelText("Banner style")).toHaveValue("default");
    fireEvent.change(within(sshCards()[0]).getByLabelText("Banner style"), { target: { value: "teal" } });

    expect(JSON.parse(localStorage.getItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY)!)[eastKey]).toEqual({ kind: "preset", style: "amber" });
    rendered.unmount();
    renderPage();
    await waitFor(() => expect(sshCards()).toHaveLength(2));
    expect(within(sshCards()[1]).getByLabelText("Banner style")).toHaveValue("amber");
    expect(JSON.parse(localStorage.getItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY)!)["tf2-main"]).toEqual({ kind: "preset", style: "slate" });
  });

  it("updates banner preferences when another browser context changes their storage key", async () => {
    const eastKey = JSON.stringify(["ssh", "east two", "tf2-main"]);
    renderPage();
    await waitFor(() => expect(sshCards()).toHaveLength(2));
    localStorage.setItem(SERVER_BANNER_OVERRIDE_STORAGE_KEY, JSON.stringify({ [eastKey]: { kind: "preset", style: "amber" } }));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: SERVER_BANNER_OVERRIDE_STORAGE_KEY, storageArea: localStorage })));
    await waitFor(() => expect(within(sshCards()[1]).getByLabelText("Banner style")).toHaveValue("amber"));
  });

  it("keeps healthy machines visible beside host-key failure and retries only the failed machine", async () => {
    mocks.servers.mockImplementation((nodeId: string) => nodeId === "east two" ? Promise.reject(new Error("Host key for east.example is not trusted yet.")) : Promise.resolve([{ nodeId, serverId: "tf2-main" }]));
    renderPage();
    await screen.findByText("Host key for east.example is not trusted yet.");
    expect(screen.getByRole("heading", { name: "tf2-main" })).toBeInTheDocument();
    expect(screen.getByText("1 of 1 servers")).toBeInTheDocument();
    const failedGroup = screen.getByRole("heading", { name: "East Ops" }).closest("section")!;
    expect(within(failedGroup).getByRole("link", { name: "Connection settings" })).toHaveAttribute("href", "/nodes#ssh-machines");
    fireEvent.change(screen.getByRole("combobox", { name: "Machine" }), { target: { value: "ssh:east two" } });
    expect(screen.getByRole("link", { name: "Download a game server" })).toHaveAttribute("href", "/games?target=ssh&nodeId=east+two");
    mocks.servers.mockResolvedValue([{ nodeId: "east two", serverId: "cs2-main" }]);
    fireEvent.click(within(failedGroup).getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "cs2-main" });
    expect(mocks.servers.mock.calls.filter(([id]) => id === "west/one")).toHaveLength(1);
    expect(screen.queryByText("Host key for east.example is not trusted yet.")).not.toBeInTheDocument();
  });

  it("counts all sources, preserves controller/local ordering and refreshes every displayed source", async () => {
    const local = missingInstall();
    local.environment!.servers = [{ id: "local-one", path: "/conf/local-one.json" }];
    mocks.local.mockReturnValue(local);
    mocks.remoteAccess.mockReturnValue({ controllerConfigured: true, remoteAuthAvailable: true, sessionReady: true, enabled: true });
    window.localStorage.setItem("alphagsm.serverFleet.scope", "remote");
    renderPage();
    await waitFor(() => expect(screen.getByText("4 of 4 servers")).toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "Machine" })).toHaveValue("all");
    expect(screen.getAllByRole("link", { name: /open server/i }).map((link) => link.getAttribute("href"))).toEqual([
      "/servers/controller-server?source=controller", "/servers/local-one?source=local", "/nodes/ssh/west%2Fone/servers/tf2-main", "/nodes/ssh/east%20two/servers/tf2-main",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await waitFor(() => expect(mocks.nodes).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mocks.remoteServers).toHaveBeenCalledTimes(2));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.servers).toHaveBeenCalledTimes(4));
  });

  it.each(["local", "local-missing-install", "local-placeholder", "authed-remote", "ssh-fleet"])("does not mount live discovery or auth in the %s preview", async (scenario) => {
    renderPage(`/servers?scenario=${scenario}`);
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    await waitFor(() => expect(mocks.nodes).not.toHaveBeenCalled());
    expect(mocks.servers).not.toHaveBeenCalled();
    expect(mocks.local).not.toHaveBeenCalled();
    expect(mocks.remoteAccess).not.toHaveBeenCalled();
    expect(mocks.remoteServers).not.toHaveBeenCalled();
    if (scenario === "ssh-fleet") {
      expect(screen.getByRole("heading", { name: "Server Library" })).toBeInTheDocument();
      expect(screen.getByText("6 of 6 servers")).toBeInTheDocument();
      expect(screen.getAllByRole("heading", { name: "tf2-main" })).toHaveLength(3);
      expect(screen.getByRole("heading", { name: "CS2 West Ops" })).toBeInTheDocument();
      expect(screen.getAllByRole("link", { name: /open server/i }).map((link) => link.getAttribute("href"))).toContain("/nodes/ssh/ssh-west/servers/tf2-main?scenario=ssh-fleet");
      fireEvent.change(screen.getByRole("combobox", { name: "Machine" }), { target: { value: "ssh:ssh-west" } });
      expect(screen.getByRole("link", { name: "Download a game server" })).toHaveAttribute("href", "/games?scenario=ssh-fleet&target=ssh&nodeId=ssh-west");
    }
  });

 it("groups online servers first and displays zero players and the current map", async () => {
    mocks.telemetry.mockImplementation(async ({ source }: { source: { nodeId: string } }) => ({
      state: source.nodeId === "east two" ? "online" : "offline", playerCount: source.nodeId === "east two" ? 0 : null,
      maxPlayers: source.nodeId === "east two" ? 8 : null, map: source.nodeId === "east two" ? "c1m1_hotel" : null,
      checkedAt: 1234, error: null,
    }));
    renderPage();
    const online = await screen.findByRole("region", { name: "Online servers" });
    await waitFor(() => expect(within(online).getByText("0 / 8 players")).toBeInTheDocument());
    expect(within(online).getByText("c1m1_hotel")).toBeInTheDocument();
    const offline = screen.getByRole("region", { name: "Offline servers" });
    expect(online.compareDocumentPosition(offline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(online).getByRole("link", { name: /open server/i })).toHaveAttribute("href", "/nodes/ssh/east%20two/servers/tf2-main");
  });

});

describe("local discovery problems on ServersPage", () => {
  const issue = "Some server definitions can't be read: broken";

  beforeEach(() => {
    window.localStorage.clear();
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.telemetry.mockResolvedValue({ state: "offline", playerCount: null, maxPlayers: null, map: null, checkedAt: 123, error: null });
    mocks.desktop.mockReturnValue(true);
    mocks.refresh.mockResolvedValue(undefined);
    mocks.remoteAccess.mockReturnValue({ controllerConfigured: false, remoteAuthAvailable: false, sessionReady: true, enabled: false });
    mocks.nodes.mockResolvedValue([]);
    const local = missingInstall();
    local.environment!.alphagsmInstalled = true;
    local.environment!.issues = [issue];
    local.environment!.servers = [
      { id: "broken", path: "/conf/broken.json", corrupt: true },
      { id: "healthy", path: "/conf/healthy.json", corrupt: false },
    ];
    mocks.local.mockReturnValue(local);
  });

  it("shows the issue and marks only the unreadable server", async () => {
    renderPage();

    expect(screen.getByText(issue).closest("details")).toBeNull();
    // A standing issue is status, not an interruption: screen readers announce it politely.
    expect(screen.getByText(issue).closest("[role=status]")).not.toBeNull();
    expect(screen.getByText(issue).closest("[role=alert]")).toBeNull();
    const broken = screen.getByRole("link", { name: "Open server broken on This machine" });
    expect(within(broken).getByText("Definition can't be read")).toBeInTheDocument();
    const healthy = screen.getByRole("link", { name: "Open server healthy on This machine" });
    expect(within(healthy).queryByText("Definition can't be read")).not.toBeInTheDocument();
  });
});
