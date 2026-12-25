import { invoke } from "@tauri-apps/api/core";
import type { LocalGameModule, LocalServerCommandResult } from "../local/api";
import type { SshNode, SshNodeServer } from "../../domain/models";
import { isTauriRuntime } from "../../platform/runtime";
import { errorMessage } from "../../platform/errors";
import { toSshError, type SshFailureDetails, type SshFailureKind } from "./sshFailure";

const DESKTOP_ONLY_SSH_MESSAGE = "SSH nodes are available in the desktop app.";
const CONSOLE_SESSION_NOT_FOUND_PREFIX = "Console session not found:";

export type SshNodeSaveInput = {
  id: string;
  name: string;
  user: string;
  host: string;
  port: number | null;
  identityFile: string | null;
  jump: string | null;
  remoteBin: string | null;
  remoteDataPath: string | null;
  remoteApiPort: number | null;
};

export type SshServerCommandName = "start" | "stop" | "restart" | "status" | "info" | "logs" | "doctor";

export type SshConsoleLaunchResult = {
  launched: boolean;
  terminal: string;
  commandPreview: string;
  sessionId: string;
};

function assertSshDesktop(): void {
  if (!isTauriRuntime()) {
    throw new Error(DESKTOP_ONLY_SSH_MESSAGE);
  }
}

async function invokeSsh<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  assertSshDesktop();
  try {
    if (args === undefined) {
      return await invoke<T>(command);
    }
    return await invoke<T>(command, args);
  } catch (error) {
    throw toSshError(error);
  }
}

export async function listSshNodes(): Promise<SshNode[]> {
  return invokeSsh<SshNode[]>("list_ssh_nodes");
}

export async function saveSshNode(input: SshNodeSaveInput): Promise<SshNode> {
  return invokeSsh<SshNode>("save_ssh_node", {
    id: input.id,
    name: input.name,
    user: input.user,
    host: input.host,
    port: input.port,
    identityFile: input.identityFile,
    jump: input.jump,
    remoteBin: input.remoteBin,
    remoteDataPath: input.remoteDataPath,
    remoteApiPort: input.remoteApiPort,
  });
}

export async function deleteSshNode(nodeId: string): Promise<void> {
  await invokeSsh<void>("delete_ssh_node", { nodeId });
}

export async function trustSshHostKey(nodeId: string, keyLine: string): Promise<void> {
  await invokeSsh<void>("trust_ssh_host_key", { nodeId, keyLine });
}

export type SshHostKeyOffer = {
  /** The exact line to save if the user trusts it. */
  line: string;
  fingerprint: string;
};

export async function readSshHostKey(nodeId: string): Promise<SshHostKeyOffer> {
  return invokeSsh<SshHostKeyOffer>("read_ssh_host_key", { nodeId });
}

export type SshHostKeyChange = {
  oldKeyType: string;
  oldFingerprint: string;
  newKeyType: string;
  newFingerprint: string;
};

export async function readSshHostKeyChange(nodeId: string): Promise<SshHostKeyChange> {
  return invokeSsh<SshHostKeyChange>("read_ssh_host_key_change", { nodeId });
}

/** Only call this for an explicit user action that showed both fingerprints. */
export async function replaceSshHostKey(
  nodeId: string,
  expectedOldFingerprint: string,
  newFingerprint: string,
): Promise<void> {
  await invokeSsh<void>("replace_ssh_host_key", { nodeId, expectedOldFingerprint, newFingerprint });
}

export type SshCheck<T> = { ok: boolean; detail: string; value: T | null };

/** Mirrors `SshNodeHealth` in src-tauri/src/alphagsm/ssh_preflight.rs. */
export type SshNodeHealth = {
  reachable: {
    ok: boolean;
    failure: (SshFailureDetails & { kind: SshFailureKind; message: string }) | null;
  };
  alphagsm: SshCheck<{ path: string; version: string }>;
  python: SshCheck<{ version: string }>;
  timeoutCmd: SshCheck<null>;
  dataPath: SshCheck<{ path: string; writable: boolean }>;
};

export async function testSshNode(nodeId: string): Promise<SshNodeHealth> {
  return invokeSsh<SshNodeHealth>("test_ssh_node", { nodeId });
}

export async function listSshNodeServers(nodeId: string): Promise<SshNodeServer[]> {
  return invokeSsh<SshNodeServer[]>("list_ssh_node_servers", { nodeId });
}

export async function listSshGameModules(nodeId: string): Promise<LocalGameModule[]> {
  return invokeSsh<LocalGameModule[]>("list_ssh_game_modules", { nodeId });
}

export async function createSshServerStreaming(
  jobId: string,
  nodeId: string,
  serverId: string,
  moduleId: string,
  runSetup: boolean,
  installDirectory?: string,
): Promise<string> {
  return invokeSsh<string>("create_ssh_server_streaming", { jobId, nodeId, serverId, moduleId, runSetup, ...(installDirectory !== undefined ? { installDirectory } : {}) });
}

/**
 * Stop a running SSH job by closing its connection; the remote command may keep
 * running. Start, restart and restore are refused.
 */
export async function cancelSshJob(jobId: string): Promise<void> {
  return invokeSsh<void>("cancel_ssh_job", { jobId });
}

export async function setupSshServerStreaming(jobId: string, nodeId: string, serverId: string, installDirectory?: string): Promise<string> {
  return invokeSsh<string>("setup_ssh_server_streaming", { jobId, nodeId, serverId, ...(installDirectory !== undefined ? { installDirectory } : {}) });
}

export async function runSshServerCommand(
  nodeId: string,
  serverId: string,
  command: SshServerCommandName,
  input: string | null,
  lines: number | null,
): Promise<LocalServerCommandResult> {
  return invokeSsh<LocalServerCommandResult>("run_ssh_server_command", {
    nodeId,
    serverId,
    command,
    input,
    lines,
  });
}

export async function connectSshServerConsole(
  nodeId: string,
  serverId: string,
): Promise<SshConsoleLaunchResult> {
  return invokeSsh<SshConsoleLaunchResult>("connect_ssh_server_console", {
    nodeId,
    serverId,
  });
}

export async function sendSshServerConsoleInput(sessionId: string, input: string): Promise<void> {
  await invokeSsh<void>("send_ssh_server_console_input", { sessionId, input });
}

export async function closeSshServerConsole(sessionId: string): Promise<void> {
  try {
    await invokeSsh<void>("close_ssh_server_console_session", { sessionId });
  } catch (error) {
    const message = errorMessage(error, "");
    if (message.startsWith(CONSOLE_SESSION_NOT_FOUND_PREFIX)) {
      return;
    }
    throw error;
  }
}
