import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectLocalSetup, type LocalSetupReport } from "../local/api";
import { isTauriRuntime } from "../../platform/runtime";
import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import { saveSetupDraft } from "./setupDraft";
import { SetupPage } from "./SetupPage";
import { setupLocalAlphaGsmStreaming } from "./setupApi";
import { inspectWindowsDockerSetup } from "./windowsDockerApi";
import { inspectWindowsTerrariaSetup } from "./windowsTerrariaApi";
import { windowsSupportMissing, windowsSupportNotRequired } from "./windowsTerrariaTestFixtures";

const events = vi.hoisted(() => new Map<string, (value: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, fn: (event: { payload: unknown }) => void) => {
  events.set(name, fn); return () => events.delete(name);
} }));
vi.mock("../local/api", () => ({ inspectLocalSetup: vi.fn(), JOB_LINE_EVENT: "job:line", JOB_FINISH_EVENT: "job:finish" }));
vi.mock("./setupApi", () => ({ setupLocalAlphaGsmStreaming: vi.fn(), getLocalJobState: vi.fn(), openLocalSetupAction: vi.fn() }));
vi.mock("./windowsDockerApi", () => ({ inspectWindowsDockerSetup: vi.fn(async () => ({ platform: "other", desktopInstalled: false, cliAvailable: false, engineStatus: "unknown", checks: [] })) }));
vi.mock("./windowsTerrariaApi", () => ({ inspectWindowsTerrariaSetup: vi.fn(), installWindowsTerrariaPrerequisite: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: vi.fn() }));
const missing: LocalSetupReport = { moduleId: null, checks: [
  { id: "host", state: "ready", message: "Computer ready" },
  { id: "runtime", state: "needsInstall", action: "prepareRuntime", message: "Prepare game software" },
] };
const ready: LocalSetupReport = { moduleId: "tf2", checks: [
  { id: "host", state: "ready", message: "Computer ready" },
  { id: "runtime", state: "ready", message: "Software ready" },
  { id: "catalog", state: "ready", message: "Games ready" },
] };
function show(url = "/setup") {
  return render(<MemoryRouter initialEntries={[url]}><SetupPage /></MemoryRouter>);
}
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  streamingJobRegistry.clearHistory();
  events.clear();
  vi.mocked(isTauriRuntime).mockReturnValue(true);
  vi.mocked(inspectLocalSetup).mockResolvedValue(missing);
  vi.mocked(setupLocalAlphaGsmStreaming).mockImplementation(async (id) => id);
  vi.mocked(inspectWindowsDockerSetup).mockResolvedValue({ platform: "other", desktopInstalled: false, cliAvailable: false, engineStatus: "unknown", checks: [] });
  vi.mocked(inspectWindowsTerrariaSetup).mockResolvedValue(windowsSupportNotRequired);
});
describe("computer setup", () => {
  it("offers Terraria support after server tools are ready while preserving the download continuation", async () => {
    vi.mocked(inspectLocalSetup).mockResolvedValue({...ready,moduleId:"terraria.vanilla"});
    vi.mocked(inspectWindowsTerrariaSetup).mockResolvedValue(windowsSupportMissing);
    show("/setup?game=terraria.vanilla");
    expect(await screen.findByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"})).toBeInTheDocument();
    expect(screen.getByRole("link",{name:"Continue with selected game"})).toHaveAttribute("href","/servers/create?module=terraria.vanilla");
  });
  it.each([
    { id: "backend", state: "needsUser", action: "startBackend", message: "Start Docker first." },
    { id: "game", state: "unavailable", message: "This game needs newer server tools." },
  ] as const)("offers tools updates when $id blocks game setup", async (blocker) => {
    vi.mocked(inspectLocalSetup).mockResolvedValue({ ...ready, toolsUpdateAvailable: true, checks: [...ready.checks, blocker] });
    show("/setup?game=tf2");
    const update = await screen.findByRole("button", { name: "Update server tools" });
    expect(screen.queryByRole("link", { name: "Continue with selected game" })).not.toBeInTheDocument();
    expect(setupLocalAlphaGsmStreaming).not.toHaveBeenCalled();
    fireEvent.click(update);
    await waitFor(() => expect(setupLocalAlphaGsmStreaming).toHaveBeenCalledTimes(1));
    const id = vi.mocked(setupLocalAlphaGsmStreaming).mock.calls[0][0];
    await act(async () => events.get("job:finish")?.({ payload: { jobId: id, exitCode: 1 } }));
    // The job card also reports its own failure, so pick out the setup warning.
    expect(await screen.findByText(/Server tools could not be updated/)).toHaveAttribute("role", "alert");
    expect(screen.getByRole("button", { name: "Update server tools" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "Continue with selected game" })).not.toBeInTheDocument();
  });

  it("offers an explicit tools update while keeping the ready computer usable", async () => {
    vi.mocked(inspectLocalSetup).mockResolvedValue({ ...ready, toolsUpdateAvailable: true });
    show("/setup?game=teamfortress2");
    const update = await screen.findByRole("button", { name: "Update server tools" });
    expect(screen.getByRole("link", { name: "Continue with selected game" })).toBeVisible();
    expect(setupLocalAlphaGsmStreaming).not.toHaveBeenCalled();
    fireEvent.click(update);
    await waitFor(() => expect(setupLocalAlphaGsmStreaming).toHaveBeenCalledTimes(1));
    const id = vi.mocked(setupLocalAlphaGsmStreaming).mock.calls[0][0];
    expect(await screen.findByRole("button", { name: "Updating server tools…" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Continue with selected game" })).toBeVisible();
    vi.mocked(inspectLocalSetup).mockResolvedValue({ ...ready, toolsUpdateAvailable: false });
    await act(async () => events.get("job:finish")?.({ payload: { jobId: id, exitCode: 0 } }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Update server tools" })).not.toBeInTheDocument());
    expect(await screen.findByRole("link", { name: "Continue with selected game" })).toBeVisible();
  });

  it("does not offer or run a tools update unless native inspection reports one", async () => {
    vi.mocked(inspectLocalSetup).mockResolvedValue(ready);
    show("/setup?game=tf2");
    expect(await screen.findByRole("link", { name: "Continue with selected game" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Update server tools" })).not.toBeInTheDocument();
    expect(setupLocalAlphaGsmStreaming).not.toHaveBeenCalled();
  });

  it("keeps the computer usable and explains a failed tools update", async () => {
    vi.mocked(inspectLocalSetup).mockResolvedValue({ ...ready, toolsUpdateAvailable: true });
    show("/setup?game=tf2");
    fireEvent.click(await screen.findByRole("button", { name: "Update server tools" }));
    await waitFor(() => expect(setupLocalAlphaGsmStreaming).toHaveBeenCalledTimes(1));
    const id = vi.mocked(setupLocalAlphaGsmStreaming).mock.calls[0][0];
    await act(async () => events.get("job:finish")?.({ payload: { jobId: id, exitCode: 1 } }));
    // The job card also reports its own failure, so pick out the setup warning.
    expect(await screen.findByText(/Server tools could not be updated/)).toHaveAttribute("role", "alert");
    expect(screen.getByRole("link", { name: "Continue with selected game" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Update server tools" })).toBeEnabled();
  });

  it("tracks preparation once across navigation and verifies before continuing", async () => {
    const view = show("/setup?game=teamfortress2");
    fireEvent.click(await screen.findByRole("button", { name: "Set up this computer" }));
    await waitFor(() => expect(setupLocalAlphaGsmStreaming).toHaveBeenCalledTimes(1));
    const id = vi.mocked(setupLocalAlphaGsmStreaming).mock.calls[0][0];
    view.unmount();
    show("/setup?game=teamfortress2");
    expect(await screen.findByRole("button", { name: "Setting up…" })).toBeDisabled();
    vi.mocked(inspectLocalSetup).mockResolvedValue(ready);
    await act(async () => {
      events.get("job:line")?.({ payload: { jobId: id, line: "Verifying software", stream: "stdout" } });
      events.get("job:finish")?.({ payload: { jobId: id, exitCode: 0 } });
    });
    expect(await screen.findByRole("link", { name: "Continue with selected game" })).toHaveAttribute("href", "/servers/create?module=tf2");
    expect(setupLocalAlphaGsmStreaming).toHaveBeenCalledTimes(1);
  });

  it("continues the selected game from Activity or after reopening without a game query", async () => {
    saveSetupDraft({ destination: "local", moduleId: "tf2", desiredName: "Friday", instanceId: "friday", step: "prepare" });
    vi.mocked(inspectLocalSetup).mockResolvedValue(ready);
    show();
    expect(await screen.findByRole("link", { name: "Continue with selected game" })).toHaveAttribute("href", "/servers/create?module=tf2");
    expect(inspectLocalSetup).toHaveBeenCalledWith("tf2");
  });

  it("uses the authoritative backend check even when Docker is installed", async () => {
    vi.mocked(inspectLocalSetup).mockResolvedValue({ ...ready, checks: [
      ...ready.checks, { id: "backend", state: "needsUser", action: "startBackend", message: "Docker needs to be started." },
    ] });
    show();
    expect(await screen.findByRole("button", { name: "Start Docker" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Continue with selected game" })).toBeNull();
    vi.mocked(inspectLocalSetup).mockResolvedValue(ready);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("link", { name: "Continue with selected game" })).toBeVisible();
  });

  it("shows an actionable recheck when inspection fails and cannot download", async () => {
    vi.mocked(inspectLocalSetup).mockRejectedValue(new Error("Host check timed out"));
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent(/check couldn’t finish/);
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "Continue with selected game" })).toBeNull();
  });

  it("guides Windows Docker setup and continues only after an authoritative backend recheck", async () => {
    vi.mocked(inspectLocalSetup).mockResolvedValue({ ...ready, checks: [...ready.checks,
      { id: "backend", state: "needsUser", action: "startBackend", message: "Start the Linux Docker engine." },
    ] });
    vi.mocked(inspectWindowsDockerSetup).mockResolvedValue({ platform: "windows", desktopInstalled: true, cliAvailable: true, engineStatus: "unavailable", checks: [] });
    show("/setup?game=tf2");
    expect(await screen.findByRole("button", { name: "Open Docker Desktop" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Start Docker" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Continue with selected game" })).not.toBeInTheDocument();
    vi.mocked(inspectWindowsDockerSetup).mockResolvedValue({ platform: "windows", desktopInstalled: true, cliAvailable: true, engineStatus: "linux", checks: [] });
    vi.mocked(inspectLocalSetup).mockResolvedValue(ready);
    fireEvent.click(screen.getByRole("button", { name: "Recheck Docker" }));
    expect(await screen.findByRole("link", { name: "Continue with selected game" })).toBeVisible();
  });

  it("keeps hosted browsing and scenarios away from native setup", async () => {
    vi.mocked(isTauriRuntime).mockReturnValue(false);
    const view = show();
    expect(screen.getByRole("heading", { name: /open the desktop app/i })).toBeVisible();
    view.unmount();
    vi.mocked(isTauriRuntime).mockReturnValue(true);
    show("/setup?scenario=local-missing-install");
    expect(screen.getByRole("button", { name: "Set up this computer" })).toBeDisabled();
    expect(inspectLocalSetup).not.toHaveBeenCalled();
    expect(setupLocalAlphaGsmStreaming).not.toHaveBeenCalled();
  });
});

vi.mock("./deviceState", () => ({ queueDeviceState: vi.fn(), persistDeviceState: vi.fn(async () => undefined) }));
