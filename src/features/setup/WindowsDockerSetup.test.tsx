import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { WindowsDockerSetup } from "./WindowsDockerSetup";

const native = vi.hoisted(() => ({ inspect: vi.fn(), open: vi.fn() }));
vi.mock("./windowsDockerApi", () => ({ inspectWindowsDockerSetup: native.inspect }));
vi.mock("./setupApi", () => ({ openLocalSetupAction: native.open }));
const missing = {
  platform: "windows", desktopInstalled: false, cliAvailable: false, engineStatus: "unavailable",
  checks: [
    { id: "windows", state: "ready", message: "Windows build meets the checked baseline." },
    { id: "virtualization", state: "unknown", message: "Windows could not verify hardware virtualization. This does not mean it is disabled." },
    { id: "wsl", state: "needsUser", message: "Install or update WSL, then check again." },
    { id: "docker", state: "needsUser", message: "Docker Desktop was not found." },
  ],
};
beforeEach(() => { native.inspect.mockReset(); native.open.mockReset(); native.inspect.mockResolvedValue(missing); native.open.mockResolvedValue("Complete the installer, then recheck Docker."); });
afterEach(cleanup);

describe("Windows Docker setup", () => {
  it("explains unknown prerequisites and opens only the official interactive installation flow", async () => {
    render(<WindowsDockerSetup onRecheck={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Download Docker Desktop" }));
    await waitFor(() => expect(native.open).toHaveBeenCalledWith("dockerInstaller"));
    expect(screen.getByText(/does not mean it is disabled/i)).toBeVisible();
    expect(screen.getByText(/Docker's own window/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Windows setup instructions" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
  });

  it("opens a freshly installed Desktop and rechecks the engine before asking setup to refresh", async () => {
    const onRecheck = vi.fn();
    native.inspect.mockResolvedValueOnce({ ...missing, desktopInstalled: true, cliAvailable: true });
    render(<WindowsDockerSetup onRecheck={onRecheck} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Docker Desktop" }));
    await waitFor(() => expect(native.open).toHaveBeenCalledWith("startDocker"));
    expect(onRecheck).not.toHaveBeenCalled();
    native.inspect.mockResolvedValue({ ...missing, desktopInstalled: true, cliAvailable: true, engineStatus: "linux" });
    fireEvent.click(screen.getByRole("button", { name: "Recheck Docker" }));
    await screen.findByText(/Linux container engine is ready/i);
    expect(native.inspect).toHaveBeenCalledTimes(2);
    expect(onRecheck).toHaveBeenCalledTimes(1);
  });

  it("requires a Linux engine rather than accepting Windows containers", async () => {
    native.inspect.mockResolvedValue({ ...missing, desktopInstalled: true, cliAvailable: true, engineStatus: "windows" });
    render(<WindowsDockerSetup onRecheck={vi.fn()} />);
    expect(await screen.findByText(/Switch to Linux containers/i)).toBeVisible();
    expect(screen.queryByText(/Linux container engine is ready/i)).not.toBeInTheDocument();
  });

  it("keeps failures actionable without exposing native diagnostics", async () => {
    native.inspect.mockRejectedValueOnce(new Error("private-native-diagnostic"));
    render(<WindowsDockerSetup onRecheck={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Docker checks could not finish/i);
    expect(screen.queryByText(/private-native-diagnostic/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Recheck Docker" }));
    expect(await screen.findByRole("button", { name: "Download Docker Desktop" })).toBeVisible();
  });

  it("does not show Windows instructions on other desktop operating systems", async () => {
    const onPlatform = vi.fn();
    native.inspect.mockResolvedValue({ ...missing, platform: "other", checks: [] });
    render(<WindowsDockerSetup onRecheck={vi.fn()} onPlatform={onPlatform} />);
    await waitFor(() => expect(onPlatform).toHaveBeenCalledWith("other"));
    expect(screen.queryByRole("heading", { name: "Set up Docker on Windows" })).not.toBeInTheDocument();
    expect(native.open).not.toHaveBeenCalled();
  });

  it("offers a collapsed optional guide while preserving the current runtime", async () => {
    render(<MemoryRouter><WindowsDockerSetup optional onRecheck={vi.fn()} /></MemoryRouter>);
    const summary = await screen.findByText("Optional Docker setup");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "Download Docker Desktop" })).not.toBeVisible();
    expect(screen.getByText(/computer keeps its current runtime/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Runtime settings", hidden: true })).toHaveAttribute("href", "/config");
    expect(native.open).not.toHaveBeenCalled();
  });
});
