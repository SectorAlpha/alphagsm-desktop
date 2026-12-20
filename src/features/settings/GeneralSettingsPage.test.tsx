import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GeneralSettingsPage } from "./GeneralSettingsPage";
import { CHECK_DESKTOP_UPDATES } from "./desktopPreferences";
const api = vi.hoisted(() => ({ native: true, preview: false, runtime: "docker", get: vi.fn(), save: vi.fn(), browse: vi.fn(), inspect: vi.fn(), status: vi.fn(), open: vi.fn(), preferences: vi.fn(), theme: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => api.native }));
vi.mock("../../app/theme", () => ({ useAppTheme: () => "dark", useThemeActions: () => ({ setTheme: api.theme }) }));
vi.mock("../servers/CatalogDestination", () => ({
  CatalogDestination: ({ page: Page }: { page: React.ComponentType<any> }) => {
    const [destination, onDestination] = requireReact.useState("local");
    return <Page destination={destination} onDestination={onDestination} scenario={api.preview ? { name: "local" } : null} fleet={{ nodes: [{ id: "west", name: "West", host: "west.example" }, { id: "east", name: "East", host: "east.example" }], inventoryByNode: {}, loading: false, error: null, refresh: vi.fn() }} local={{ status: "ready", environment: { runtimeBackend: api.runtime, dockerInstalled: true } }} />;
  },
  DestinationSelect: ({ destination, onDestination }: any) => <label>Where to install<select value={destination} onChange={event => onDestination(event.target.value)}><option value="local">This computer</option><option value="ssh:west">West</option><option value="ssh:east">East</option><option value="ssh:missing">Missing</option></select></label>,
}));
import * as requireReact from "react";
vi.mock("../servers/installationFolders", async original => ({ ...await original<typeof import("../servers/installationFolders")>(), getInstallationFolder: api.get, saveInstallationFolder: api.save, chooseInstallationFolder: api.browse }));
vi.mock("./dockerStatus", () => ({ inspectDockerStatus: api.inspect }));
vi.mock("../setup/setupApi", () => ({ openLocalSetupAction: api.open }));
vi.mock("../updates/updateApi", () => ({ getDesktopUpdateStatus: api.status }));
vi.mock("./desktopPreferences", async original => ({ ...await original<typeof import("./desktopPreferences")>(), saveDesktopPreferences: api.preferences }));
afterEach(() => { cleanup(); localStorage.clear(); });
beforeEach(() => {
  vi.clearAllMocks(); api.native = true; api.preview = false; api.runtime = "docker";
  api.get.mockImplementation(async (node: string | null) => ({ folder: node ? `/${node}/games` : "/srv/games" }));
  api.save.mockImplementation(async (_node: string | null, folder: string) => ({ folder }));
  api.inspect.mockResolvedValue({ cliAvailable: true, engineState: "unavailable", engineType: null, platform: "linux", message: "Docker needs to be started." });
  api.status.mockResolvedValue({ currentVersion: "0.1.0", installationMode: "manual", busyReason: null });
  api.preferences.mockResolvedValue(undefined);
});
function view() { return render(<MemoryRouter><GeneralSettingsPage /></MemoryRouter>); }
describe("General settings", () => {
  it("saves a machine default without showing a server override, and rejects invalid paths", async () => {
    view(); expect(await screen.findByLabelText("Default folder for new servers")).toHaveValue("/srv/games");
    expect(screen.queryByText("Use a different folder for this server")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Default folder for new servers"), { target: { value: "relative" } });
    expect(screen.getByRole("button", { name: "Save default folder" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Default folder for new servers"), { target: { value: "/data/games" } });
    fireEvent.click(screen.getByRole("button", { name: "Save default folder" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith(null, "/data/games"));
    fireEvent.change(screen.getByLabelText("Where to install"), { target: { value: "ssh:west" } });
    await waitFor(() => expect(screen.getByLabelText("Default folder for new servers")).toHaveValue("/west/games"));
    expect(screen.queryByRole("button", { name: "Browse default folder" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Default folder for new servers"), { target: { value: "/srv/remote" } });
    fireEvent.click(screen.getByRole("button", { name: "Save default folder" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith("west", "/srv/remote"));
    expect(screen.getByText(/Remote runtime configuration is separate/)).toBeVisible();
  });
  it("ignores late machine reads and makes unavailable machines explicit", async () => {
    let finish!: (value: { folder: string }) => void;
    api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    view(); fireEvent.change(screen.getByLabelText("Where to install"), { target: { value: "ssh:east" } });
    expect(await screen.findByLabelText("Default folder for new servers")).toHaveValue("/east/games");
    await act(async () => finish({ folder: "/late/local" }));
    expect(screen.getByLabelText("Default folder for new servers")).toHaveValue("/east/games");
    fireEvent.change(screen.getByLabelText("Where to install"), { target: { value: "ssh:missing" } });
    expect(screen.getByText(/selected machine is unavailable/i)).toBeVisible();
    expect(api.get).not.toHaveBeenCalledWith("missing");
  });
  it("retains a failed edit and retries a failed folder read", async () => {
    api.get.mockRejectedValueOnce(new Error("Cannot read machine settings")); view();
    expect(await screen.findByText("Cannot read machine settings")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Retry folder settings" }));
    await screen.findByLabelText("Default folder for new servers");
    api.save.mockRejectedValueOnce(new Error("Cannot save folder"));
    fireEvent.change(screen.getByLabelText("Default folder for new servers"), { target: { value: "/data/games" } });
    fireEvent.click(screen.getByRole("button", { name: "Save default folder" }));
    expect(await screen.findByText("Cannot save folder")).toBeVisible();
    expect(screen.getByLabelText("Default folder for new servers")).toHaveValue("/data/games");
  });
  it("reports the engine check rather than treating an installed Docker binary as ready", async () => {
    view(); expect(await screen.findByText("Docker needs to be started.")).toBeVisible();
    expect(screen.queryByText("Docker is ready")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set up this computer" })).toHaveAttribute("href", "/setup");
    expect(screen.getByRole("link", { name: /Advanced runtime settings/ })).toHaveAttribute("href", "/config");
  });
  it("checks Docker independently of the runtime currently used by servers", async () => {
    api.runtime = "subprocess";
    api.inspect.mockResolvedValue({ cliAvailable: true, engineState: "running", engineType: "linux", platform: "linux", message: "The Docker engine is running with Linux containers." });
    view();
    expect(await screen.findByText("The Docker engine is running with Linux containers.")).toBeVisible();
    expect(screen.getByText("Configured runtime: Direct on this computer")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start Docker" })).not.toBeInTheDocument();
    expect(api.inspect).toHaveBeenCalledOnce();
  });
  it("starts Docker only after an explicit action and can recheck its status", async () => {
    api.open.mockResolvedValue("Complete the operating-system prompt, then recheck Docker.");
    view(); await screen.findByText("Docker needs to be started.");
    expect(api.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start Docker" }));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith("startDocker"));
    fireEvent.click(screen.getByRole("button", { name: "Recheck Docker" }));
    await waitFor(() => expect(api.inspect).toHaveBeenCalledTimes(2));
  });
  it.each(["browser", "preview"])("guards every native settings action in %s", async mode => {
    api.native = mode !== "browser"; api.preview = mode === "preview"; view();
    expect(screen.getByText(/Open the desktop app outside preview/)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Automatically check for updates" })).toBeDisabled();
    expect(api.get).not.toHaveBeenCalled(); expect(api.inspect).not.toHaveBeenCalled(); expect(api.status).not.toHaveBeenCalled(); expect(api.save).not.toHaveBeenCalled();
  });
  it("saves automatic checking preference and dispatches an explicit update check", async () => {
    view(); await screen.findByText(/Installed version: 0.1.0/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Automatically check for updates" }));
    await waitFor(() => expect(api.preferences).toHaveBeenCalledWith({ automaticUpdates: false }));
    const listener = vi.fn(); window.addEventListener(CHECK_DESKTOP_UPDATES, listener);
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(listener).toHaveBeenCalledTimes(1); window.removeEventListener(CHECK_DESKTOP_UPDATES, listener);
    fireEvent.change(screen.getByLabelText("Colour theme"), { target: { value: "light" } });
    expect(api.theme).toHaveBeenCalledWith("light");
  });
});
