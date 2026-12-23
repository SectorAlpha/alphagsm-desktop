import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ status: vi.fn(), check: vi.fn(), download: vi.fn(), install: vi.fn(), listen: vi.fn(), persist: vi.fn(), open: vi.fn(), jobs: [] as unknown[] }));
vi.mock("./updateApi", () => ({ getDesktopUpdateStatus: api.status, checkDesktopUpdate: api.check, downloadDesktopUpdate: api.download, installDesktopUpdate: api.install, listenDesktopUpdateProgress: api.listen, openDesktopReleasePage: api.open, RELEASES_URL: "https://github.com/SectorAlpha/alphagsm-desktop/releases/latest" }));
vi.mock("../setup/deviceState", () => ({ persistDeviceState: api.persist }));
vi.mock("../jobs/useJobStream", () => ({ useSharedJobs: () => ({ activeJobs: api.jobs }) }));
import { DesktopUpdates } from "./DesktopUpdates";
import { CHECK_DESKTOP_UPDATES } from "../settings/desktopPreferences";
const dispose = vi.fn();
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear(); api.jobs = [];
  api.status.mockResolvedValue({ currentVersion: "0.1.0", installationMode: "automatic", busyReason: null });
  api.check.mockResolvedValue({ version: "0.2.0", notes: "Better server management" });
  api.listen.mockResolvedValue(dispose); api.download.mockResolvedValue(undefined);
  api.install.mockResolvedValue(undefined); api.persist.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
async function openUpdate() {
  render(<DesktopUpdates enabled />);
  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  await screen.findByRole("heading", { name: "Update available: 0.2.0" });
}
describe("desktop updates", () => {
  it("never invokes the native bridge when disabled in a browser or preview", () => {
    render(<DesktopUpdates enabled={false} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(api.status).not.toHaveBeenCalled(); expect(api.check).not.toHaveBeenCalled();
  });
  it("respects disabled automatic checks while allowing a manual request from Settings", async () => {
    vi.useFakeTimers();
    localStorage.setItem("alphagsm.desktopPreferences", JSON.stringify({ automaticUpdates: false }));
    render(<DesktopUpdates enabled />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.check).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new CustomEvent(CHECK_DESKTOP_UPDATES)); });
    expect(api.check).toHaveBeenCalledOnce();
    expect(screen.getByRole("heading", { name: "Update available: 0.2.0" })).toBeVisible();
  });
  it("reopens a verified update from Settings without discarding its download", async () => {
    await openUpdate(); fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    await screen.findByRole("button", { name: "Restart to update" });
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    await act(async () => { window.dispatchEvent(new CustomEvent(CHECK_DESKTOP_UPDATES)); });
    expect(screen.getByRole("button", { name: "Restart to update" })).toBeVisible();
    expect(api.check).toHaveBeenCalledOnce();
  });
  it("checks automatically without downloading or blocking server operations", async () => {
    vi.useFakeTimers(); render(<DesktopUpdates enabled />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole("heading", { name: "Update available: 0.2.0" })).toBeVisible();
    expect(api.download).not.toHaveBeenCalled(); expect(api.install).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("region", { name: "Desktop updates" })).not.toBeInTheDocument();
    expect(localStorage.getItem("alphagsm.dismissedDesktopUpdate")).toBe("0.2.0");
  });
  it("does not replace a downloaded update with a later startup check", async () => {
    vi.useFakeTimers(); render(<DesktopUpdates enabled />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Check for updates" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Download update" })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole("button", { name: "Restart to update" })).toBeVisible();
    expect(api.check).toHaveBeenCalledOnce();
  });
  it("lets a manual check reopen a previously dismissed version", async () => {
    localStorage.setItem("alphagsm.dismissedDesktopUpdate", "0.2.0");
    await openUpdate();
    expect(screen.getByRole("button", { name: "Download update" })).toBeVisible();
  });
  it("downloads only after consent and installs only after a second click", async () => {
    await openUpdate();
    fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    await screen.findByRole("button", { name: "Restart to update" });
    expect(api.listen).toHaveBeenCalledBefore(api.download);
    expect(dispose).toHaveBeenCalled(); expect(api.install).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Restart to update" }));
    await waitFor(() => expect(api.install).toHaveBeenCalledOnce());
    expect(api.persist).toHaveBeenCalledBefore(api.install);
  });
  it("shows download progress and releases its listener on completion", async () => {
    let complete!: () => void;
    api.download.mockImplementation(() => new Promise<void>(resolve => { complete = resolve; }));
    await openUpdate(); fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    await waitFor(() => expect(api.download).toHaveBeenCalledOnce());
    act(() => api.listen.mock.calls[0][0]({ downloaded: 25, total: 100 }));
    expect(screen.getByRole("progressbar", { name: "Update download" })).toHaveAttribute("value", "25");
    await act(async () => complete());
    expect(screen.getByRole("button", { name: "Restart to update" })).toBeVisible();
    expect(dispose).toHaveBeenCalledOnce();
  });
  it("shows verification separately before enabling installation", async () => {
    let complete!: () => void;
    api.download.mockImplementation(() => new Promise<void>(resolve => { complete = resolve; }));
    await openUpdate(); fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    await waitFor(() => expect(api.download).toHaveBeenCalledOnce());
    act(() => api.listen.mock.calls[0][0]({ phase: "verifying", downloaded: 100, total: 100 }));
    expect(screen.getByText("Verifying update…")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Restart to update" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    await act(async () => { window.dispatchEvent(new CustomEvent(CHECK_DESKTOP_UPDATES)); });
    expect(screen.getByText("Verifying update…")).toBeVisible();
    expect(api.check).toHaveBeenCalledOnce();
    await act(async () => complete());
    expect(screen.getByRole("button", { name: "Restart to update" })).toBeVisible();
  });
  it("preserves the downloaded update if saving state fails before restart", async () => {
    api.persist.mockRejectedValueOnce(new Error("Unable to save pending server jobs."));
    await openUpdate(); fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restart to update" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to save pending server jobs");
    expect(api.install).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Restart to update" })).toBeEnabled();
  });
  it("offers a fresh check after native installation fails", async () => {
    api.install.mockRejectedValueOnce(new Error("Installer could not replace this application."));
    await openUpdate(); fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restart to update" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not replace");
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });
  it("defers installation while the frontend is tracking active server jobs", async () => {
    api.jobs = [{}]; await openUpdate();
    fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    expect(await screen.findByRole("button", { name: "Restart to update" })).toBeDisabled();
    expect(api.install).not.toHaveBeenCalled();
  });
  it("does not install while native consoles or jobs are active", async () => {
    api.status.mockResolvedValue({ currentVersion: "0.1.0", installationMode: "automatic", busyReason: "Disconnect active consoles before updating." });
    await openUpdate(); fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    expect(await screen.findByRole("button", { name: "Restart to update" })).toBeDisabled();
    expect(screen.getByText("Disconnect active consoles before updating.")).toBeVisible();
    expect(api.install).not.toHaveBeenCalled();
  });
  it("offers the GitHub release page for package-managed installations", async () => {
    api.status.mockResolvedValue({ currentVersion: "0.1.0", installationMode: "manual", busyReason: null });
    await openUpdate();
    expect(screen.getByRole("link", { name: "Download from GitHub" })).toHaveAttribute("href", "https://github.com/SectorAlpha/alphagsm-desktop/releases/latest");
    expect(screen.queryByRole("button", { name: "Download update" })).not.toBeInTheDocument();
  });
  it("does not call an unavailable release feed up to date", async () => {
    api.check.mockRejectedValue(new Error("No published update feed is available yet."));
    render(<DesktopUpdates enabled />); fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No published update feed");
    expect(screen.queryByText("You’re up to date.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });
  it("keeps signature or interrupted-download failures retryable without installing", async () => {
    api.download.mockRejectedValue(new Error("Update signature verification failed."));
    await openUpdate(); fireEvent.click(screen.getByRole("button", { name: "Download update" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("signature verification failed");
    expect(api.install).not.toHaveBeenCalled(); expect(dispose).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });
  it("reports no newer version only after a successful check", async () => {
    api.check.mockResolvedValue(null); render(<DesktopUpdates enabled />);
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText("You’re up to date.")).toBeVisible();
  });
});
