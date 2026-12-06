import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import type { SshFleetState } from "./useSshFleet";
import { SshServerActions } from "./SshServerActions";

afterEach(() => { cleanup(); for (const job of streamingJobRegistry.getSnapshot().activeJobs) for (const handler of jobFinishHandlers) handler({ payload: { jobId: job.id, exitCode: 1 } }); jobFinishHandlers.clear(); streamingJobRegistry.clearHistory(); });
const jobFinishHandlers = new Set<(event: { payload: { jobId: string; exitCode: number } }) => void>();

const tauriState = vi.hoisted(() => ({
  enabled: true,
}));

const runSshServerCommandMock = vi.hoisted(() => vi.fn());
const connectSshServerConsoleMock = vi.hoisted(() => vi.fn());
const closeSshServerConsoleMock = vi.hoisted(() => vi.fn());
const sendSshServerConsoleInputMock = vi.hoisted(() => vi.fn());
const fleetState = vi.hoisted(() => ({ current: {} as SshFleetState }));
const setupMock = vi.hoisted(() => vi.fn());
vi.mock("./useSshFleet", () => ({ useSshFleet: () => fleetState.current }));
const listenMock = vi.hoisted(() => vi.fn());
const consoleListeners = vi.hoisted(() => ({
  output: null as ((event: { payload: { sessionId: string; chunk: string } }) => void) | null,
  exit: null as ((event: { payload: { sessionId: string; exitCode: number | null } }) => void) | null,
}));

vi.mock("../../platform/runtime", () => ({
  isTauriRuntime: () => tauriState.enabled,
}));

vi.mock("./sshNodes", () => ({
  setupSshServerStreaming: (...args: unknown[]) => setupMock(...args),
  runSshServerCommand: (...args: unknown[]) => runSshServerCommandMock(...args),
  connectSshServerConsole: (...args: unknown[]) => connectSshServerConsoleMock(...args),
  closeSshServerConsole: (...args: unknown[]) => closeSshServerConsoleMock(...args),
  sendSshServerConsoleInput: (...args: unknown[]) => sendSshServerConsoleInputMock(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

function renderActions(path = "/nodes/ssh/games-1/servers/cs2") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/nodes/ssh/:nodeId/servers/:serverId" element={<SshServerActions />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("SshServerActions", () => {
  beforeEach(() => {
    tauriState.enabled = true;
    streamingJobRegistry.clearHistory();
    setupMock.mockReset().mockImplementation(async (id: string) => id);
    fleetState.current = { available: true, nodes: [{ id: "games-1", name: "Games", user: "operator", host: "games.example", port: 22 }] as SshFleetState["nodes"], inventoryByNode: { "games-1": { servers: [{ nodeId: "games-1", serverId: "cs2" }], loading: false, error: null } }, loading: false, error: null, refresh: vi.fn(), retryNode: vi.fn() };
    runSshServerCommandMock.mockReset();
    connectSshServerConsoleMock.mockReset();
    closeSshServerConsoleMock.mockReset();
    sendSshServerConsoleInputMock.mockReset();
    closeSshServerConsoleMock.mockResolvedValue(undefined);
    listenMock.mockReset();
    consoleListeners.output = null;
    consoleListeners.exit = null;
    listenMock.mockImplementation(async (eventName: string, handler: unknown) => {
      if (eventName === "job:finish") { const finish = handler as (event: { payload: { jobId: string; exitCode: number } }) => void; jobFinishHandlers.add(finish); return () => jobFinishHandlers.delete(finish); }
      if (eventName === "alphagsm-console-output") {
        consoleListeners.output = handler as typeof consoleListeners.output;
      }
      if (eventName === "alphagsm-console-exit") {
        consoleListeners.exit = handler as typeof consoleListeners.exit;
      }
      return () => undefined;
    });
  });

  it.each(["info", "logs", "doctor"] as const)("runs safe inspection %s with exact target arguments", async (command) => {
    runSshServerCommandMock.mockResolvedValue({ command, commandPreview: `ssh alphagsm cs2 ${command}`, success: true, exitCode: 0, stdout: "inspected", stderr: "" });
    renderActions(); await userEvent.click(screen.getByRole("button", { name: command[0].toUpperCase() + command.slice(1) }));
    expect(runSshServerCommandMock).toHaveBeenCalledWith("games-1", "cs2", command, null, null);
    expect(screen.getByText(/Games.*operator@games.example:22/)).toBeInTheDocument();
  });

  it("shows an explicit unavailable target rather than enabling commands for an unknown node", () => {
    renderActions("/nodes/ssh/deleted/servers/cs2"); expect(screen.getByText(/SSH machine is unavailable/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
  });

  it("tracks explicit setup in the shared owner and leaves the form busy after invocation acceptance", async () => {
    renderActions(); const setup = screen.getByRole("button", { name: "Download and set up" });
    fireEvent.click(setup); fireEvent.click(setup);
    await waitFor(() => expect(setupMock).toHaveBeenCalledWith(expect.any(String), "games-1", "cs2"));
    expect(setupMock).toHaveBeenCalledTimes(1); expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(streamingJobRegistry.getSnapshot().activeJobs[0]).toMatchObject({ command: "setup", target: { transport: "ssh", nodeId: "games-1", nodeName: "Games" } });
  });

  it("blocks matching background setup after navigation while allowing the same server id on another node", async () => {
    const started = streamingJobRegistry.startJob("setup", "cs2", "Background setup", async (id) => id, { transport: "ssh", nodeId: "games-1", nodeName: "Games" })!;
    await act(async () => { await started.completion; });
    const first = renderActions(); expect(screen.getByRole("button", { name: "Start" })).toBeDisabled(); expect(screen.getByText("Background setup")).toBeInTheDocument(); first.unmount();
    fleetState.current.nodes.push({ ...fleetState.current.nodes[0], id: "games-2", name: "Second" });
    renderActions("/nodes/ssh/games-2/servers/cs2"); expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });

  it("keeps a matching background job's terminal result visible after navigating back", async () => {
    const started = streamingJobRegistry.startJob("setup", "cs2", "Background setup", async (id) => id, { transport: "ssh", nodeId: "games-1", nodeName: "Games" })!;
    await act(async () => { await started.completion; }); renderActions();
    expect(screen.getByText("Background setup")).toBeInTheDocument();
    act(() => { for (const handler of jobFinishHandlers) handler({ payload: { jobId: started.jobId, exitCode: 1 } }); });
    expect(screen.getByText("Background setup")).toBeInTheDocument(); expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });

  it("renders scenario fixture placement and preview notice without enabling native calls", () => {
    renderActions("/nodes/ssh/ssh-west/servers/tf2-main?scenario=ssh-fleet");
    expect(screen.getByText(/West SSH Machine.*west.ssh.example/)).toBeInTheDocument(); expect(screen.getByText(/Preview only/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Info" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download and set up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Connect console" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Back to Fleet" })).toHaveAttribute("href", "/servers?scenario=ssh-fleet"); expect(setupMock).not.toHaveBeenCalled(); expect(connectSshServerConsoleMock).not.toHaveBeenCalled();
  });

  it("runs allowlisted commands and shows the command result", async () => {
    runSshServerCommandMock.mockResolvedValue({
      command: "status",
      commandPreview: "ssh alphagsm cs2 status",
      success: true,
      exitCode: 0,
      stdout: "server online",
      stderr: "status warning",
    });

    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Status" }));

    await waitFor(() => {
      expect(runSshServerCommandMock).toHaveBeenCalledWith("games-1", "cs2", "status", null, null);
    });
    expect(screen.getByText("ssh alphagsm cs2 status")).toBeInTheDocument();
    expect(screen.getByLabelText("SSH command stdout")).toHaveTextContent("server online");
    expect(screen.getByLabelText("SSH command stderr")).toHaveTextContent("status warning");
  });

  it("streams console output for the connected SSH session", async () => {
    connectSshServerConsoleMock.mockResolvedValue({
      launched: true,
      terminal: "ssh",
      commandPreview: "ssh alphagsm cs2 connect",
      sessionId: "sess-1",
    });

    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));

    await waitFor(() => {
      expect(connectSshServerConsoleMock).toHaveBeenCalledWith("games-1", "cs2");
      expect(consoleListeners.output).not.toBeNull();
    });

    consoleListeners.output?.({
      payload: { sessionId: "other-session", chunk: "ignore me" },
    });
    consoleListeners.output?.({
      payload: { sessionId: "sess-1", chunk: "ready\n" },
    });

    expect(await screen.findByLabelText("Console output")).toHaveTextContent("ready");
    expect(screen.getByLabelText("Console output")).not.toHaveTextContent("ignore me");

    consoleListeners.exit?.({
      payload: { sessionId: "sess-1", exitCode: 0 },
    });
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();
  });

  it("sends a console line through the session stdin wrapper", async () => {
    connectSshServerConsoleMock.mockResolvedValue({
      launched: true,
      terminal: "ssh",
      commandPreview: "ssh alphagsm cs2 connect",
      sessionId: "sess-1",
    });
    sendSshServerConsoleInputMock.mockResolvedValue(undefined);

    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    const line = await screen.findByLabelText("Console line");
    await userEvent.type(line, "say hello;id");
    await userEvent.click(screen.getByRole("button", { name: "Send line" }));

    await waitFor(() => {
      expect(sendSshServerConsoleInputMock).toHaveBeenCalledWith("sess-1", "say hello;id");
    });
    expect(runSshServerCommandMock).not.toHaveBeenCalled();
  });

  it("shows the error when a console line is rejected", async () => {
    connectSshServerConsoleMock.mockResolvedValue({
      launched: true,
      terminal: "ssh",
      commandPreview: "ssh alphagsm cs2 connect",
      sessionId: "sess-1",
    });
    sendSshServerConsoleInputMock.mockRejectedValue(
      new Error("Send input must be 1 to 200 printable ASCII characters without a newline."),
    );

    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    await userEvent.type(await screen.findByLabelText("Console line"), "say hello");
    await userEvent.click(screen.getByRole("button", { name: "Send line" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Send input must be 1 to 200 printable ASCII characters without a newline.",
    );
    expect(runSshServerCommandMock).not.toHaveBeenCalled();
  });

  it("closes the SSH console when leaving the page", async () => {
    connectSshServerConsoleMock.mockResolvedValue({
      launched: true,
      terminal: "ssh",
      commandPreview: "ssh alphagsm cs2 connect",
      sessionId: "sess-1",
    });

    const view = renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    await waitFor(() => {
      expect(consoleListeners.output).not.toBeNull();
    });

    view.unmount();

    await waitFor(() => {
      expect(closeSshServerConsoleMock).toHaveBeenCalledWith("sess-1");
    });
  });

  it("closes the previous SSH console before connecting again", async () => {
    const order: string[] = [];
    connectSshServerConsoleMock.mockImplementation(async () => {
      const sessionId = connectSshServerConsoleMock.mock.calls.length === 1 ? "sess-1" : "sess-2";
      order.push(`connect:${sessionId}`);
      return {
        launched: true,
        terminal: "ssh",
        commandPreview: "ssh alphagsm cs2 connect",
        sessionId,
      };
    });
    closeSshServerConsoleMock.mockImplementation(async (sessionId: string) => {
      order.push(`close:${sessionId}`);
    });

    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    await waitFor(() => {
      expect(consoleListeners.output).not.toBeNull();
    });
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));

    await waitFor(() => {
      expect(connectSshServerConsoleMock).toHaveBeenCalledTimes(2);
    });
    const firstClose = order.indexOf("close:sess-1");
    const secondConnect = order.indexOf("connect:sess-2");
    expect(firstClose).toBeGreaterThanOrEqual(0);
    expect(firstClose).toBeLessThan(secondConnect);
    expect(closeSshServerConsoleMock).toHaveBeenCalledWith("sess-1");
  });

  it("hides SSH server actions outside the desktop app", () => {
    tauriState.enabled = false;
    renderActions();

    expect(screen.getByText("SSH nodes are available in the desktop app.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect console" })).not.toBeInTheDocument();
  });

  it("summarizes nonzero command failures and clears the old result during the next command", async () => {
    let finishStatus: ((result: unknown) => void) | undefined;
    runSshServerCommandMock.mockResolvedValueOnce({ command: "start", commandPreview: "ssh alphagsm cs2 start", success: false, exitCode: 17, stdout: "old output", stderr: "docker unavailable" })
      .mockImplementationOnce(() => new Promise((resolve) => { finishStatus = resolve; }));
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Start failed (exit code 17).");
    expect(screen.getByLabelText("SSH command stderr")).toHaveTextContent("docker unavailable");
    await userEvent.click(screen.getByRole("button", { name: "Status" }));
    expect(screen.getByRole("button", { name: "Checking status…" })).toBeDisabled();
    expect(screen.queryByLabelText("SSH command stdout")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => finishStatus?.({ command: "status", commandPreview: "ssh alphagsm cs2 status", success: true, exitCode: 0, stdout: "running", stderr: "" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Status completed.");
    expect(screen.getByLabelText("SSH command stdout")).toHaveTextContent("running");
  });

  it("shows pending console connection and guards repeated clicks before launch completes", async () => {
    let finishConnection: ((result: unknown) => void) | undefined;
    connectSshServerConsoleMock.mockImplementation(() => new Promise((resolve) => {
      finishConnection = resolve;
      if (connectSshServerConsoleMock.mock.calls.length === 1) {
        fireEvent.click(screen.getByRole("button", { name: "Connect console" }));
      }
    }));
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    expect(connectSshServerConsoleMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Connecting console…" })).toBeDisabled();
    await act(async () => finishConnection?.({ launched: true, terminal: "ssh", commandPreview: "ssh alphagsm cs2 connect", sessionId: "sess-1" }));
    expect(await screen.findByRole("button", { name: "Connect console" })).toBeEnabled();
  });
});

vi.mock("../setup/deviceState", () => ({ queueDeviceState: vi.fn(), persistDeviceState: vi.fn(async () => undefined) }));
