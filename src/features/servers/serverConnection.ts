import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";
export type ServerConnectionReport = {
  serverId: string;
  runtimeStatus: "running" | "stopped" | "unknown";
  localAddress: string | null;
  lanAddress?: string | null;
  externallyVerified: boolean;
  message: string;
};
export async function inspectLocalServerConnection(serverId: string): Promise<ServerConnectionReport> {
  if (!isTauriRuntime()) throw new Error("Connection checks require AlphaGSM Desktop.");
  return invoke("inspect_local_server_connection", { serverId });
}
