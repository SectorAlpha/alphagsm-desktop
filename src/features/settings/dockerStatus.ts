import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";
export type DockerStatus = {
  cliAvailable: boolean;
  engineState: "running" | "unavailable" | "unknown";
  engineType: "linux" | "windows" | null;
  platform: "linux" | "windows" | "macos" | "other";
  message: string;
};
export function inspectDockerStatus(): Promise<DockerStatus> {
  if (!isTauriRuntime()) throw new Error("Docker status requires the desktop app.");
  return invoke("inspect_docker_status");
}
