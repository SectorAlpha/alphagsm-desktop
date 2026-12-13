import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

export interface WindowsDockerSetupReport {
  platform: "windows" | "other";
  desktopInstalled: boolean;
  cliAvailable: boolean;
  engineStatus: "linux" | "windows" | "unavailable" | "unknown";
  checks: { id: "windows" | "memory" | "virtualization" | "wsl" | "docker"; state: "ready" | "needsUser" | "unknown" | "unavailable"; message: string }[];
}

export function inspectWindowsDockerSetup(): Promise<WindowsDockerSetupReport> {
  if (!isTauriRuntime()) throw new Error("Docker setup requires the desktop app.");
  return invoke("inspect_windows_docker_setup");
}
