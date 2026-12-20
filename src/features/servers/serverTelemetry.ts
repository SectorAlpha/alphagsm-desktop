import { invoke } from "@tauri-apps/api/core";
import type { ServerTarget } from "./serverTargets";

export type TelemetryTarget = { id: string; source: ServerTarget };
export type ServerTelemetry = {
  state: "online" | "offline" | "unavailable";
  runtimeRunning?: boolean;
  playerCount: number | null;
  maxPlayers: number | null;
  map: string | null;
  checkedAt: number;
  error: string | null;
};
export type TelemetrySnapshot = Omit<ServerTelemetry, "state"> & { state: ServerTelemetry["state"] | "checking" };

export function inspectServerTelemetry({ id, source }: TelemetryTarget): Promise<ServerTelemetry> {
  return invoke<ServerTelemetry>("inspect_server_telemetry", {
    serverId: id, nodeId: source.transport === "ssh" ? source.nodeId : null,
  });
}
