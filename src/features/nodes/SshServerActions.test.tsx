import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { streamingJobRegistry } from "../jobs/streamingJobRegistry";
import type { SshFleetState } from "./useSshFleet";
import type { TelemetrySnapshot } from "../servers/serverTelemetry";
import { SshServerActions } from "./SshServerActions";
import { SshNodeError } from "./sshFailure";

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
const telemetry = vi.hoisted(() => ({ current: null as TelemetrySnapshot | null, refresh: vi.fn(), inspect: vi.fn() }));
vi.mock("../servers/useServerTelemetry", () => ({ useServerTelemetry: () => ({
  byId: { [JSON.stringify(["ssh", "games-1", "cs2"])]: telemetry.current }, refresh: telemetry.refresh,
}) }));
vi.mock("../servers/serverTelemetry", () => ({ inspectServerTelemetry: telemetry.inspect }));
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
    telemetry.current = { state: "offline", runtimeRunning: false, playerCount: null, maxPlayers: null, map: null, checkedAt: 1, error: null };
    telemetry.refresh.mockReset().mockResolvedValue(undefined);
    telemetry.inspect.mockReset().mockImplementation(async () => telemetry.current);
    streamingJobRegistry.clearHistory();
    setupMock.mockReset().mockImplementation(async (id: string) => id);
    fleetState.current = { available: true, nodes: [{ id: "games-1", name: "Games", user: "operator", host: "games.example", port: 22 }] as SshFleetState["nodes"], inventoryByNode: { "games-1": { servers: [{ nodeId: "games-1", serverId: "cs2" }], loading: false, error: null } }, loading: false, error: null, refresh: vi.fn(), retryNode: vi.fn(), saveNode: vi.fn(), suspendNode: vi.fn(), removeNode: vi.fn() };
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


  it.each([
    ["online", true], ["unavailable", true], ["unavailable", false], ["checking", false], ["offline", true],
  ] as const)("blocks setup for status %s with runtime running %s", (state, runtimeRunning) => {
    telemetry.current = { ...telemetry.current!, state, runtimeRunning };
    renderActions();
    const setup = screen.getByRole("button", { name: "Download and set up" });
    expect(setup).toBeDisabled();
    fireEvent.click(setup);
    expect(setupMock).not.toHaveBeenCalled();
  });

  it("rechecks a stopped server before setup and rejects a newly running runtime", async () => {
    telemetry.inspect.mockResolvedValue({ ...telemetry.current!, state: "online", runtimeRunning: true });
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Download and set up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Stop the server before");
    expect(setupMock).not.toHaveBeenCalled();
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

  it("offers disconnect instead of another connection while the console is open", async () => {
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
    expect(screen.queryByRole("button", { name: "Connect console" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Disconnect console" }));
    await userEvent.click(await screen.findByRole("button", { name: "Connect console" }));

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

  it("captures output and exit emitted before the connection response", async () => {
    connectSshServerConsoleMock.mockImplementation(async () => {
      consoleListeners.output?.({ payload: { sessionId: "early", chunk: "ready before launch\n" } });
      consoleListeners.exit?.({ payload: { sessionId: "early", exitCode: 17 } });
      return { launched: true, terminal: "ssh", commandPreview: "ssh connect", sessionId: "early" };
    });
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    expect(await screen.findByLabelText("Console output")).toHaveTextContent("ready before launch");
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();
    expect(screen.getByLabelText("Console line")).toBeDisabled();
  });

  it("retains the line until Enter submission is delivered to SSH stdin", async () => {
    let deliver: (() => void) | undefined;
    connectSshServerConsoleMock.mockResolvedValue({ launched: true, terminal: "ssh", sessionId: "sess-1" });
    sendSshServerConsoleInputMock.mockImplementation(() => new Promise<void>((resolve) => { deliver = resolve; }));
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    const input = await screen.findByLabelText("Console line");
    await userEvent.type(input, "say hello{Enter}");
    expect(sendSshServerConsoleInputMock).toHaveBeenCalledWith("sess-1", "say hello");
    expect(input).toHaveValue("say hello");
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
    await act(async () => deliver?.());
    expect(input).toHaveValue("");
    expect(screen.getByText(/Command sent.*Check the console for a response/i)).toBeInTheDocument();
  });

  it("retains failed input and provides a retryable delivery error", async () => {
    connectSshServerConsoleMock.mockResolvedValue({ launched: true, terminal: "ssh", sessionId: "sess-1" });
    sendSshServerConsoleInputMock.mockRejectedValue(new Error("SSH console write failed: broken pipe."));
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    const input = await screen.findByLabelText("Console line");
    await userEvent.type(input, "say retained{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("broken pipe");
    expect(input).toHaveValue("say retained");
    expect(screen.getByRole("button", { name: "Send line" })).toBeEnabled();
  });

  it("does not launch if exit listener registration fails and releases the output listener", async () => {
    const release = vi.fn();
    listenMock.mockImplementation(async (name: string) => {
      if (name === "alphagsm-console-output") return release;
      if (name === "alphagsm-console-exit") throw new Error("Console event listener unavailable.");
      return () => undefined;
    });
    connectSshServerConsoleMock.mockResolvedValue({ launched: true, terminal: "ssh", sessionId: "sess-1" });
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Console event listener unavailable.");
    expect(connectSshServerConsoleMock).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases a listener whose registration finishes after navigation", async () => {
    let register: ((release: () => void) => void) | undefined;
    const release = vi.fn();
    listenMock.mockImplementation((name: string) => name === "alphagsm-console-output"
      ? new Promise<() => void>((resolve) => { register = resolve; })
      : Promise.resolve(() => undefined));
    const view = renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    view.unmount();
    await act(async () => register?.(release));
    expect(release).toHaveBeenCalledTimes(1);
    expect(connectSshServerConsoleMock).not.toHaveBeenCalled();
  });

  it("closes a launch response arriving after navigation and releases both listeners", async () => {
    let finish: ((launch: unknown) => void) | undefined;
    const release = vi.fn();
    listenMock.mockImplementation(async () => release);
    connectSshServerConsoleMock.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const view = renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    view.unmount();
    await act(async () => finish?.({ launched: true, terminal: "ssh", sessionId: "late" }));
    expect(closeSshServerConsoleMock).toHaveBeenCalledWith("late");
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("disconnects the console without running a stop command and retains its output", async () => {
    connectSshServerConsoleMock.mockResolvedValue({ launched: true, terminal: "ssh", sessionId: "sess-1" });
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    act(() => consoleListeners.output?.({ payload: { sessionId: "sess-1", chunk: "last output" } }));
    await userEvent.click(screen.getByRole("button", { name: "Disconnect console" }));
    expect(closeSshServerConsoleMock).toHaveBeenCalledWith("sess-1");
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();
    expect(screen.getByLabelText("Console output")).toHaveTextContent("last output");
    expect(runSshServerCommandMock).not.toHaveBeenCalled();
  });

  it("does not surface an old disconnect failure in a replacement connection", async () => {
    let failClose: ((error: Error) => void) | undefined;
    connectSshServerConsoleMock
      .mockResolvedValueOnce({ launched: true, terminal: "ssh", sessionId: "sess-1" })
      .mockResolvedValueOnce({ launched: true, terminal: "ssh", sessionId: "sess-2" });
    closeSshServerConsoleMock.mockImplementationOnce(() => new Promise((_, reject) => { failClose = reject; }));
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    await userEvent.click(screen.getByRole("button", { name: "Disconnect console" }));
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    await act(async () => failClose?.(new Error("Old disconnect failed.")));
    expect(screen.queryByText("Old disconnect failed.")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Console line"), "say second{Enter}");
    expect(sendSshServerConsoleInputMock).toHaveBeenCalledWith("sess-2", "say second");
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
    expect(await screen.findByText("Status completed.")).toBeInTheDocument();
    expect(screen.getByLabelText("SSH command stdout")).toHaveTextContent("running");
  });

  it("shows pending console connection and guards repeated clicks before launch completes", async () => {
    let finishConnection: ((result: unknown) => void) | undefined;
    let connectButton: HTMLElement;
    connectSshServerConsoleMock.mockImplementation(() => new Promise((resolve) => {
      finishConnection = resolve;
      if (connectSshServerConsoleMock.mock.calls.length === 1) {
        fireEvent.click(connectButton);
      }
    }));
    renderActions();
    connectButton = screen.getByRole("button", { name: "Connect console" });
    await userEvent.click(connectButton);
    expect(connectSshServerConsoleMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Connecting console…" })).toBeDisabled();
    await act(async () => finishConnection?.({ launched: true, terminal: "ssh", commandPreview: "ssh alphagsm cs2 connect", sessionId: "sess-1" }));
    expect(await screen.findByRole("button", { name: "Disconnect console" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Connect console" })).not.toBeInTheDocument();
  });

  it("shows why the console ended when its connection failed", async () => {
    connectSshServerConsoleMock.mockResolvedValue({ launched: true, terminal: "desktop-client-console", commandPreview: "ssh", sessionId: "s1" });
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));
    await screen.findByRole("button", { name: "Disconnect console" });

    act(() => consoleListeners.exit?.({ payload: { sessionId: "s1", exitCode: 255, failure: { kind: "connection-lost", message: "The connection to games.example was lost." } } as never }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The connection to games.example was lost."));
    expect(screen.queryByRole("button", { name: "Disconnect console" })).not.toBeInTheDocument();
  });

  it("shows a failure that ended the console before the connection response", async () => {
    connectSshServerConsoleMock.mockImplementation(async () => {
      consoleListeners.exit?.({ payload: { sessionId: "s1", exitCode: 255, failure: { kind: "auth-rejected", message: "games.example rejected the SSH key for operator." } } as never });
      return { launched: true, terminal: "desktop-client-console", commandPreview: "ssh", sessionId: "s1" };
    });
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Connect console" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("rejected the SSH key"));
  });

  it("offers a status check when a command may still be running", async () => {
    runSshServerCommandMock
      .mockRejectedValueOnce(new SshNodeError("start on games.example didn't finish within 900 s.", "still-running", {}))
      .mockResolvedValue({ command: "status", commandPreview: "ssh", success: true, exitCode: 0, stdout: "", stderr: "" });
    renderActions();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("didn't finish"));

    await userEvent.click(screen.getByRole("button", { name: "Check server status" }));

    await waitFor(() => expect(runSshServerCommandMock).toHaveBeenLastCalledWith("games-1", "cs2", "status", null, null));
    expect(runSshServerCommandMock).toHaveBeenCalledTimes(2);
  });
});

vi.mock("../setup/deviceState", () => ({ queueDeviceState: vi.fn(), persistDeviceState: vi.fn(async () => undefined) }));
