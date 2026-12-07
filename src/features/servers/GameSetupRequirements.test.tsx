import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameSetupRequirements } from "./GameSetupRequirements";

const inspectMock = vi.hoisted(() => vi.fn());
vi.mock("../setup/gameRequirementsApi", () => ({ inspectLocalGameRequirements: inspectMock }));
afterEach(cleanup);

const report = {
  moduleId: "terraria.vanilla", requirementsKnown: false, requiresManualSetup: false,
  directoryRequiresPort: true, agreement: null, unsupportedInputs: ["url"],
  fields: [
    { key: "port", label: "Game port", description: "The game listener.", valueType: "integer", required: false },
    { key: "directory", label: "Installation folder", description: "Where to download files.", valueType: "string", required: false },
    { key: "version", label: "Game version", description: "Version to download.", valueType: "string", required: false },
  ],
};

describe("GameSetupRequirements", () => {
  beforeEach(() => { inspectMock.mockReset(); inspectMock.mockResolvedValue(report); window.localStorage.clear(); });

  it("collects only declared optional values without putting them in a draft", async () => {
    const onChange = vi.fn(); const onReady = vi.fn();
    render(<GameSetupRequirements moduleId="terraria.vanilla" enabled disabled={false} onChange={onChange} onReady={onReady} />);
    const version = await screen.findByLabelText("Game version");
    expect(screen.getByText(/Additional requirements remain unverified/)).toBeInTheDocument();
    expect(onReady).toHaveBeenLastCalledWith(true);
    fireEvent.change(version, { target: { value: "1.4.5" } });
    expect(onChange).toHaveBeenLastCalledWith({ version: "1.4.5" });
    expect(window.localStorage.length).toBe(0);
    expect(screen.queryByLabelText(/password|token/i)).not.toBeInTheDocument();
  });

  it("shows declared prerequisites while preserving unknown requirements and correct credential locations", async () => {
    inspectMock.mockResolvedValue({ ...report, declarations: [
      { id: "steam-account", kind: "download", title: "Steam download account", details: ["Use the shared account in Runtime & Config, under [downloader.steamcmd]."] },
      { id: "provider-0", kind: "provider", title: "Publisher setup", details: ["Set the game server authentication token in this server's Settings before starting."] },
    ] });
    render(<GameSetupRequirements moduleId="terraria.vanilla" enabled disabled={false} onChange={vi.fn()} onReady={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "Steam download account" })).toBeInTheDocument();
    expect(screen.getByText(/shared account in Runtime & Config/)).toBeInTheDocument();
    expect(screen.getByText(/game server authentication token/)).toBeInTheDocument();
    expect(screen.getByText(/Additional requirements remain unverified/)).toBeInTheDocument();
    expect(screen.queryByText(/Tokens and passwords belong in/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/password|token/i)).not.toBeInTheDocument();
  });

  it("requires an explicit port before accepting a custom installation folder", async () => {
    const onChange = vi.fn(); const onReady = vi.fn();
    render(<GameSetupRequirements moduleId="terraria.vanilla" enabled disabled={false} onChange={onChange} onReady={onReady} />);
    fireEvent.change(await screen.findByLabelText("Installation folder"), { target: { value: "/tmp/friday-game" } });
    expect(onReady).toHaveBeenLastCalledWith(false);
    expect(screen.getByText(/Enter a game port to use a custom installation folder/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Game port"), { target: { value: "7788" } });
    expect(onReady).toHaveBeenLastCalledWith(true);
    expect(onChange).toHaveBeenLastCalledWith({ port: 7788, directory: "/tmp/friday-game" });
  });

  it("blocks download when inspection fails and offers a retry", async () => {
    inspectMock.mockRejectedValueOnce(new Error("unsafe secret diagnostic"));
    const onReady = vi.fn();
    render(<GameSetupRequirements moduleId="terraria.vanilla" enabled disabled={false} onChange={vi.fn()} onReady={onReady} />);
    expect(await screen.findByRole("button", { name: "Check game options again" })).toBeInTheDocument();
    expect(screen.queryByText(/unsafe secret/)).not.toBeInTheDocument();
    expect(onReady).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Check game options again" }));
    await waitFor(() => expect(onReady).toHaveBeenLastCalledWith(true));
  });

  it("clears choices when changing games and blocks unsupported required interactions", async () => {
    const onChange = vi.fn(); const onReady = vi.fn();
    const view = render(<GameSetupRequirements moduleId="terraria.vanilla" enabled disabled={false} onChange={onChange} onReady={onReady} />);
    fireEvent.change(await screen.findByLabelText("Game version"), { target: { value: "1.4.5" } });
    inspectMock.mockResolvedValue({ ...report, moduleId: "other", fields: [], requiresManualSetup: true, unsupportedInputs: ["LICENSE"] });
    view.rerender(<GameSetupRequirements moduleId="other" enabled disabled={false} onChange={onChange} onReady={onReady} />);
    expect(await screen.findByText(/Guided download is unavailable/)).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(onReady).toHaveBeenLastCalledWith(false);
  });
});
