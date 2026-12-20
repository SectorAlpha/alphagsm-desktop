import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

export type WindowsTerrariaRequirementId = "vc2010-sp1-x86" | "directx-june2010-x86" | "xna-framework40-x86";
export type WindowsTerrariaSupportStatus = "ready" | "missing" | "unavailable" | "restart-required";
export interface WindowsTerrariaRequirement {
  id: WindowsTerrariaRequirementId;
  name: string;
  status: WindowsTerrariaSupportStatus;
  message: string;
  officialUrl: string;
}
export interface WindowsTerrariaSetupReport {
  platform: "windows" | "other";
  applicable: boolean;
  status: WindowsTerrariaSupportStatus;
  prerequisiteId: "terraria-windows";
  requirements: WindowsTerrariaRequirement[];
  name: string;
  message: string;
  officialUrl: string;
  canInstall: boolean;
}

export function inspectWindowsTerrariaSetup(moduleId: string): Promise<WindowsTerrariaSetupReport> {
  if (!isTauriRuntime()) throw new Error("Windows support checks require the desktop app.");
  return invoke("inspect_windows_terraria_setup", { moduleId });
}

export function installWindowsTerrariaPrerequisite(jobId: string, requirementId: WindowsTerrariaRequirementId): Promise<string> {
  if (!isTauriRuntime()) throw new Error("Installing Windows support requires the desktop app.");
  return invoke("install_windows_terraria_prerequisite", { jobId, expectedRequirementId: requirementId });
}
