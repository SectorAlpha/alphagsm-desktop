import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

export type LocalJobState = {
  jobId: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  exitCode: number | null;
  lines: string[];
};

function desktop() {
  if (!isTauriRuntime()) throw new Error("Computer setup requires the desktop app.");
}

export function setupLocalAlphaGsmStreaming(jobId: string): Promise<string> {
  desktop();
  return invoke("setup_local_alphagsm_streaming", { jobId });
}

export function getLocalJobState(jobId: string): Promise<LocalJobState> {
  desktop();
  return invoke("get_local_job_state", { jobId });
}

export function setupLocalServerStreaming(jobId: string, serverId: string, eulaAccepted?: boolean, setupValues?: import("./gameRequirementsApi").GameSetupValues, downloadOnly?: boolean, installDirectory?: string): Promise<string> {
  desktop();
  return invoke("setup_local_server_streaming", { jobId, serverId, ...(eulaAccepted !== undefined ? { eulaAccepted } : {}), ...(setupValues !== undefined ? { setupValues } : {}), ...(downloadOnly ? { downloadOnly: true } : {}), ...(installDirectory !== undefined ? { installDirectory } : {}) });
}

export function openLocalSetupAction(action: "dockerInstaller" | "startDocker" | "wslGuide"): Promise<string> {
  desktop();
  return invoke("open_local_setup_action", { action });
}
