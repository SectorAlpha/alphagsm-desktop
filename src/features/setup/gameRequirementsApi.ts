import { invoke } from "@tauri-apps/api/core";

export interface GameSetupValues {
  port?: number;
  directory?: string;
  version?: string;
}

export interface LocalGameRequirements {
  moduleId: string;
  requirementsKnown: boolean;
  fields: {
    key: "port" | "directory" | "version";
    label: string;
    description: string;
    valueType: "integer" | "string";
    required: boolean;
  }[];
  unsupportedInputs: string[];
  requiresManualSetup: boolean;
  directoryRequiresPort: boolean;
  agreement: "minecraftEula" | null;
  declarations?: {
    id: string;
    kind: "runtime" | "download" | "provider" | "network" | "platform" | "files";
    title: string;
    details: string[];
  }[];
}

export function inspectLocalGameRequirements(moduleId: string): Promise<LocalGameRequirements> {
  return invoke("inspect_local_game_requirements", { moduleId });
}
