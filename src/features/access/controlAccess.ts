import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

export const accessActions = ["status", "logs", "start", "stop", "restart"] as const;
export type AccessAction = typeof accessActions[number];
export const actionLabels: Record<AccessAction, string> = { status: "View status", logs: "View logs", start: "Start server", stop: "Stop server", restart: "Restart server" };
export type ControlProfile = { id: string; name: string; clientId: string; socketPath: string; nodeId: string | null };
export type AccessResource = { id: string; name: string; kind: string; actions: AccessAction[]; grants: string[]; containerId?: string | null; incarnation?: number };
export type AccessGrant = { id: string; issuer: string; recipient: string; parentId: string | null; resources: string[]; actions: AccessAction[]; expiresAt: number; canDelegate: boolean; depth: number; revoked?: boolean; active?: boolean };
export type AccessList = { resources: AccessResource[]; grants: AccessGrant[]; issuedGrants?: AccessGrant[] };
export type ControlJob = { id: string; resourceId: string; actor: string; grantId: string; action: AccessAction; status: "queued" | "running" | "completed" | "failed"; createdAt: number; error?: string };
export type ControlOperation = "capabilities" | "access.list" | "grant.issue" | "grant.revoke" | "server.status" | "server.logs" | "server.start" | "server.stop" | "server.restart" | "job.get";
const safeErrors = new Set([
  "Server access is unavailable.", "Server access was denied or revoked.",
  "This AlphaGSM installation does not support delegated access.", "The access profile is unavailable.",
  "The SSH machine is unavailable or its host key is not trusted.",
  "The access profile could not be saved. Check its version and unlock your system keyring.",
]);
async function native<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriRuntime()) throw new Error("Server access requires the desktop app.");
  try { return await invoke<T>(command, args); }
  catch (failure) {
    const text = typeof failure === "string" ? failure : failure instanceof Error ? failure.message : "";
    throw new Error(safeErrors.has(text) ? text : "Server access is unavailable.");
  }
}
export function listControlProfiles(): Promise<ControlProfile[]> { return native("list_control_profiles"); }
export function importControlProfile(name: string, profileJson: string): Promise<ControlProfile> { return native("import_control_profile", { name, profileJson }); }
export function removeControlProfile(profileId: string): Promise<void> { return native("remove_control_profile", { profileId }); }
export function requestControl<T>(profileId: string, operation: ControlOperation, params: Record<string, unknown>): Promise<T> { return native("request_control_access", { profileId, operation, params }); }

export function grantFor(resource: AccessResource, action: AccessAction, access: AccessList, clientId: string): AccessGrant | undefined {
  if (!resource.actions.includes(action)) return undefined;
  return access.grants.find(grant => resource.grants.includes(grant.id) && grant.recipient === clientId
    && grant.active !== false && !grant.revoked && grant.resources.includes(resource.id) && grant.actions.includes(action) && grant.expiresAt * 1000 > Date.now());
}
