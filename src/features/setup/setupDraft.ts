import { queueDeviceState } from "./deviceState";
export type GuidedSetupStep = "choose" | "prepare" | "download" | "join";
export type SetupDraft = {
  version: 1;
  destination: string;
  moduleId: string;
  desiredName: string;
  instanceId: string;
  step: GuidedSetupStep;
  operationId?: string;
  installDirectory?: string;
};
const key = "alphagsm.guidedSetupDrafts";
type Store = { version: 1; lastDestination: string; drafts: Record<string, SetupDraft> };
function readStore(): Store {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (value?.version === 1 && value.drafts && typeof value.drafts === "object") return value;
  } catch { /* Storage can be unavailable in a restricted webview. */ }
  return { version: 1, lastDestination: "local", drafts: {} };
}
function valid(draft: unknown): draft is SetupDraft {
  if (!draft || typeof draft !== "object") return false;
  const d = draft as SetupDraft;
  return d.version === 1 && (d.destination === "local" || /^ssh:[^\s]+$/.test(d.destination))
    && typeof d.moduleId === "string" && typeof d.desiredName === "string"
    && typeof d.instanceId === "string" && /^[A-Za-z0-9._-]*$/.test(d.instanceId)
    && ["choose", "prepare", "download", "join"].includes(d.step)
    && (d.operationId === undefined || typeof d.operationId === "string")
    && (d.installDirectory === undefined || typeof d.installDirectory === "string");
}
export function readSetupDraft(destination?: string, moduleId?: string | null): SetupDraft | null {
  const store = readStore();
  const draft = store.drafts[destination ?? store.lastDestination];
  return valid(draft) && (!moduleId || draft.moduleId === moduleId) ? draft : null;
}
export function saveSetupDraft(draft: Omit<SetupDraft, "version"> | SetupDraft): SetupDraft {
  // Whitelist nonsecret fields even when a caller passes a larger object.
  const saved: SetupDraft = { version: 1, destination: draft.destination, moduleId: draft.moduleId,
    desiredName: draft.desiredName, instanceId: draft.instanceId, step: draft.step,
    ...(draft.operationId ? { operationId: draft.operationId } : {}),
    ...(draft.installDirectory !== undefined ? { installDirectory: draft.installDirectory } : {}) };
  if (!valid(saved)) return saved;
  const store = readStore();
  try { localStorage.setItem(key, JSON.stringify({ version: 1, lastDestination: saved.destination,
    drafts: { ...store.drafts, [saved.destination]: saved } })); queueDeviceState(); } catch { /* Keep the current in-memory form usable. */ }
  return saved;
}
export function clearSetupDraft(destination: string) {
  const store = readStore();
  delete store.drafts[destination];
  try { localStorage.setItem(key, JSON.stringify(store)); queueDeviceState(); } catch { /* Optional persistence. */ }
}
export function allocateInstanceId(name: string, registered: readonly string[] = []) {
  let base = name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "game-server";
  const reserved = ["help", "create", "up", "down", "shell", "logs", "compose", "ps", "self-update", "setup", "start", "stop", "restart", "kill", "activate", "deactivate", "status", "send", "message", "connect", "dump", "set", "backup", "restore", "wipe", "query", "info", "doctor"];
  const windowsDevice = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(base);
  if (!/^[a-z0-9]/.test(base) || /^\d+$/.test(base) || reserved.includes(base) || windowsDevice) base = `game-${base}`;
  base = base.slice(0, 64);
  let id = base;
  for (let copy = 2; registered.includes(id); copy++) {
    const suffix = `-${copy}`;
    id = `${base.slice(0, 64 - suffix.length)}${suffix}`;
  }
  return id;
}
export function resolveHostModule<T extends { id: string; aliases: string[] }>(modules: readonly T[], requested: string): T | null {
  const exact = modules.find((entry) => entry.id === requested);
  if (exact) return exact;
  const matches = modules.filter((entry) => entry.aliases.includes(requested));
  return matches.length === 1 ? matches[0] : null;
}

/** Keep operator choices and recovery identity until installation completes. */
export function shouldResumeSetupDraft(draft: SetupDraft, jobStatus?: string): boolean {
  return draft.step !== "join" && jobStatus !== "completed";
}
