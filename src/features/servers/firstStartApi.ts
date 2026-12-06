import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";
export type FirstStartReport = { serverId: string; moduleId?: string | null; canCreateWorld: boolean; worldState: "missing" | "present" | "unknown"; message: string; worldName?: string | null; worldSize?: 1 | 2 | 3 | null; legacyWorldDetected?: boolean };
export async function inspectLocalFirstStart(serverId: string): Promise<FirstStartReport> {
  if (!isTauriRuntime()) throw new Error("World checks require AlphaGSM Desktop.");
  return invoke("inspect_local_first_start", { serverId });
}
export async function startLocalWorld(jobId: string, serverId: string, options: {worldName:string;worldSize:1|2|3}): Promise<string> {
  if (!isTauriRuntime()) throw new Error("Creating a world requires AlphaGSM Desktop.");
  return invoke("start_local_world_streaming", { jobId, serverId, options });
}
