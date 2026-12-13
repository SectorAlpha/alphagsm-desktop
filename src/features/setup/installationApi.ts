import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

export type LocalServerInstallationReport = {
  serverId: string;
  moduleId: string | null;
  operationStatus: "active" | "completed" | "failed" | "interrupted" | "unknown";
  registration: "registered" | "missing" | "unknown";
  payloadStatus: "installed" | "missing" | "unknown";
  runtimeStatus: "running" | "stopped" | "unknown";
  message: string;
};

export function inspectLocalServerInstallation(serverId: string, jobId: string, operationStartedAt?: number): Promise<LocalServerInstallationReport> {
  if (!isTauriRuntime()) throw new Error("Installation checks require the desktop app.");
  if (operationStartedAt !== undefined && (!Number.isSafeInteger(operationStartedAt) || operationStartedAt < 0)) {
    throw new Error("The saved operation timestamp could not be verified.");
  }
  return invoke("inspect_local_server_installation", { serverId, jobId, ...(operationStartedAt === undefined ? {} : { operationStartedAt }) });
}
