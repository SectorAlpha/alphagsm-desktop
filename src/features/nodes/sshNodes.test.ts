import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SshNodeSaveInput } from "./sshNodes";

const invokeMock = vi.fn();
const isTauriRuntimeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock("../../platform/runtime", () => ({
  isTauriRuntime: () => isTauriRuntimeMock(),
}));

const desktopMessage = "SSH nodes are available in the desktop app.";

const saveInput: SshNodeSaveInput = {
  id: "games-1",
  name: "Games",
  user: "operator",
  host: "games.example",
  port: 22,
  identityFile: null,
  jump: null,
  remoteBin: "alphagsm",
  remoteDataPath: ".alphagsm/conf",
  remoteApiPort: null,
};

describe("sshNodes", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    isTauriRuntimeMock.mockReset();
  });

  it("passes explicit new installation paths while omitted setup paths preserve existing locations", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const api = await import("./sshNodes");
    await api.createSshServerStreaming("job-new", "west", "friday", "tf2", true, "/srv/friday");
    expect(invokeMock).toHaveBeenCalledWith("create_ssh_server_streaming", {
      jobId: "job-new", nodeId: "west", serverId: "friday", moduleId: "tf2", runSetup: true, installDirectory: "/srv/friday",
    });
    await api.setupSshServerStreaming("job-retry", "west", "friday");
    expect(invokeMock).toHaveBeenLastCalledWith("setup_ssh_server_streaming", { jobId: "job-retry", nodeId: "west", serverId: "friday" });
  });

  it("rejects SSH node calls outside the desktop app", async () => {
    isTauriRuntimeMock.mockReturnValue(false);
    const api = await import("./sshNodes");

    await expect(api.listSshNodes()).rejects.toThrow(desktopMessage);
    await expect(api.saveSshNode(saveInput)).rejects.toThrow(desktopMessage);
    await expect(api.deleteSshNode("games-1")).rejects.toThrow(desktopMessage);
    await expect(api.trustSshHostKey("games-1", "key")).rejects.toThrow(desktopMessage);
    await expect(api.readSshHostKey("games-1")).rejects.toThrow(desktopMessage);
    await expect(api.listSshNodeServers("games-1")).rejects.toThrow(desktopMessage);
    await expect(api.listSshGameModules("games-1")).rejects.toThrow(desktopMessage);
    await expect(api.createSshServerStreaming("job-1", "games-1", "cs2", "cs2server", true)).rejects.toThrow(desktopMessage);
    await expect(api.setupSshServerStreaming("job-1", "games-1", "cs2")).rejects.toThrow(desktopMessage);
    await expect(api.runSshServerCommand("games-1", "cs2", "status", null, null)).rejects.toThrow(
      desktopMessage,
    );
    await expect(api.connectSshServerConsole("games-1", "cs2")).rejects.toThrow(desktopMessage);
    await expect(api.sendSshServerConsoleInput("sess-1", "say hello")).rejects.toThrow(desktopMessage);
    await expect(api.closeSshServerConsole("sess-1")).rejects.toThrow(desktopMessage);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("invokes the desktop SSH node commands", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockResolvedValue([]);
    const api = await import("./sshNodes");

    await api.listSshNodes();
    expect(invokeMock).toHaveBeenCalledWith("list_ssh_nodes");

    invokeMock.mockResolvedValueOnce({ ...saveInput, port: 22 });
    await api.saveSshNode(saveInput);
    expect(invokeMock).toHaveBeenCalledWith("save_ssh_node", saveInput);

    invokeMock.mockResolvedValueOnce(undefined);
    await api.deleteSshNode("games-1");
    expect(invokeMock).toHaveBeenCalledWith("delete_ssh_node", { nodeId: "games-1" });

    invokeMock.mockResolvedValueOnce(undefined);
    await api.trustSshHostKey("games-1", "games.example ssh-ed25519 AAA");
    expect(invokeMock).toHaveBeenCalledWith("trust_ssh_host_key", {
      nodeId: "games-1",
      keyLine: "games.example ssh-ed25519 AAA",
    });

    const offer = { line: "games.example ssh-ed25519 AAA", fingerprint: "SHA256:example-offered-fingerprint" };
    invokeMock.mockResolvedValueOnce(offer);
    await expect(api.readSshHostKey("games-1")).resolves.toEqual(offer);
    expect(invokeMock).toHaveBeenCalledWith("read_ssh_host_key", { nodeId: "games-1" });

    invokeMock.mockResolvedValueOnce([{ nodeId: "games-1", serverId: "cs2" }]);
    await expect(api.listSshNodeServers("games-1")).resolves.toEqual([
      { nodeId: "games-1", serverId: "cs2" },
    ]);
    expect(invokeMock).toHaveBeenCalledWith("list_ssh_node_servers", { nodeId: "games-1" });

    const commandResult = {
      command: "status",
      commandPreview: "ssh alphagsm cs2 status",
      success: true,
      exitCode: 0,
      stdout: "started",
      stderr: "",
    };
    invokeMock.mockResolvedValueOnce(commandResult);
    await expect(api.runSshServerCommand("games-1", "cs2", "status", null, null)).resolves.toEqual(
      commandResult,
    );
    expect(invokeMock).toHaveBeenCalledWith("run_ssh_server_command", {
      nodeId: "games-1",
      serverId: "cs2",
      command: "status",
      input: null,
      lines: null,
    });

    const launch = {
      launched: true,
      terminal: "ssh",
      commandPreview: "ssh alphagsm cs2 connect",
      sessionId: "sess-1",
    };
    invokeMock.mockResolvedValueOnce(launch);
    await expect(api.connectSshServerConsole("games-1", "cs2")).resolves.toEqual(launch);
    expect(invokeMock).toHaveBeenCalledWith("connect_ssh_server_console", {
      nodeId: "games-1",
      serverId: "cs2",
    });

    invokeMock.mockResolvedValueOnce(undefined);
    await api.sendSshServerConsoleInput("sess-1", "say hello");
    expect(invokeMock).toHaveBeenCalledWith("send_ssh_server_console_input", {
      sessionId: "sess-1",
      input: "say hello",
    });

    invokeMock.mockResolvedValueOnce(undefined);
    await api.closeSshServerConsole("sess-1");
    expect(invokeMock).toHaveBeenCalledWith("close_ssh_server_console_session", {
      sessionId: "sess-1",
    });
  });

  it("ignores a console that has already exited", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockRejectedValue("Console session not found: sess-1");
    const { closeSshServerConsole } = await import("./sshNodes");

    await expect(closeSshServerConsole("sess-1")).resolves.toBeUndefined();
  });

  it("passes the catalog and provisioning contracts through unchanged", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    const api = await import("./sshNodes");
    const modules = [{ id: "tf2", displayName: "Team Fortress 2", namespace: null, aliases: [], supported: true, disabledReason: null }];
    invokeMock.mockResolvedValueOnce(modules);
    await expect(api.listSshGameModules("games-1")).resolves.toEqual(modules);
    expect(invokeMock).toHaveBeenLastCalledWith("list_ssh_game_modules", { nodeId: "games-1" });
    invokeMock.mockResolvedValueOnce("job-create");
    await expect(api.createSshServerStreaming("job-create", "games-1", "tf2", "tf2", false)).resolves.toBe("job-create");
    expect(invokeMock).toHaveBeenLastCalledWith("create_ssh_server_streaming", {
      jobId: "job-create", nodeId: "games-1", serverId: "tf2", moduleId: "tf2", runSetup: false,
    });
    invokeMock.mockResolvedValueOnce("job-setup");
    await expect(api.setupSshServerStreaming("job-setup", "games-1", "tf2")).resolves.toBe("job-setup");
    expect(invokeMock).toHaveBeenLastCalledWith("setup_ssh_server_streaming", {
      jobId: "job-setup", nodeId: "games-1", serverId: "tf2",
    });
    for (const command of ["info", "logs", "doctor"] as const) {
      await api.runSshServerCommand("games-1", "tf2", command, null, 50);
      expect(invokeMock).toHaveBeenLastCalledWith("run_ssh_server_command", {
        nodeId: "games-1", serverId: "tf2", command, input: null, lines: 50,
      });
    }
  });

  it("normalizes provisioning bridge string errors", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockRejectedValue("Remote Python 3 is unavailable.");
    const api = await import("./sshNodes");
    await expect(api.listSshGameModules("games-1")).rejects.toThrow("Remote Python 3 is unavailable.");
    await expect(api.createSshServerStreaming("job-1", "games-1", "tf2", "tf2", true)).rejects.toThrow("Remote Python 3 is unavailable.");
    await expect(api.setupSshServerStreaming("job-1", "games-1", "tf2")).rejects.toThrow("Remote Python 3 is unavailable.");
  });

  it("reports console close failures other than a missing session", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockRejectedValue("ssh failed");
    const { closeSshServerConsole } = await import("./sshNodes");

    await expect(closeSshServerConsole("sess-1")).rejects.toThrow("ssh failed");
  });

  it("wraps string bridge errors so callers can read the message", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockRejectedValue("Host key for games.example is not trusted yet.");
    const { listSshNodeServers } = await import("./sshNodes");

    await expect(listSshNodeServers("games-1")).rejects.toThrow(
      "Host key for games.example is not trusted yet.",
    );
  });

  it("keeps the kind and fields of a structured bridge failure", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockRejectedValue({
      kind: "refused",
      message: "games.example refused the connection on port 22. Is SSH running there?",
      host: "games.example",
      port: 22,
    });
    const { listSshNodeServers } = await import("./sshNodes");
    const { sshFailureKind, SshNodeError } = await import("./sshFailure");

    const error = await listSshNodeServers("games-1").catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(SshNodeError);
    expect(error).toMatchObject({
      message: "games.example refused the connection on port 22. Is SSH running there?",
      kind: "refused",
      details: { host: "games.example", port: 22 },
    });
    expect(sshFailureKind(error)).toBe("refused");
  });

  it("gives a plain string failure no kind", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockRejectedValue("SSH node games-1 was not found.");
    const { runSshServerCommand } = await import("./sshNodes");
    const { sshFailureKind } = await import("./sshFailure");

    const error = await runSshServerCommand("games-1", "cs2", "status", null, null).catch(
      (reason: unknown) => reason,
    );

    expect(error).toMatchObject({ message: "SSH node games-1 was not found." });
    expect(sshFailureKind(error)).toBeUndefined();
  });

  it("reads and replaces a changed host key with both fingerprints", async () => {
    isTauriRuntimeMock.mockReturnValue(true);
    invokeMock.mockResolvedValue({ oldKeyType: "ssh-rsa", oldFingerprint: "SHA256:old", newKeyType: "ssh-rsa", newFingerprint: "SHA256:new" });
    const { readSshHostKeyChange, replaceSshHostKey } = await import("./sshNodes");

    await expect(readSshHostKeyChange("games-1")).resolves.toEqual({ oldKeyType: "ssh-rsa", oldFingerprint: "SHA256:old", newKeyType: "ssh-rsa", newFingerprint: "SHA256:new" });
    expect(invokeMock).toHaveBeenLastCalledWith("read_ssh_host_key_change", { nodeId: "games-1" });
    await replaceSshHostKey("games-1", "SHA256:old", "SHA256:new");
    expect(invokeMock).toHaveBeenLastCalledWith("replace_ssh_host_key", {
      nodeId: "games-1", expectedOldFingerprint: "SHA256:old", newFingerprint: "SHA256:new",
    });
  });
});
