import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

const keys = ["alphagsm.guidedSetupDrafts", "alphagsm.serverDisplayNames",
  "alphagsm.pendingJobs.v1", "alphagsm.jobHistory"] as const;
let writes = Promise.resolve();
let lastQueued = "";

/** Hydrate before importing the app, so job recovery sees saved checkpoints. */
export async function hydrateDeviceState() {
  if (!isTauriRuntime()) return;
  const saved = await invoke<Record<string, string>>("load_guided_state");
  for (const key of keys) {
    if (typeof saved[key] === "string") localStorage.setItem(key, saved[key]);
  }
}

/** Persist only the nonsecret setup and job records selected above. */
export function persistDeviceState(): Promise<void> {
  if (!isTauriRuntime()) return Promise.resolve();
  const values = Object.fromEntries(keys.flatMap((key) => {
    const value = localStorage.getItem(key);
    return value === null ? [] : [[key, value]];
  }));
  const serialized = JSON.stringify(values);
  if (serialized === lastQueued) return writes;
  lastQueued = serialized;
  writes = writes.catch(() => undefined).then(() => invoke<void>("save_guided_state", { values }))
    .catch((error) => { if (lastQueued === serialized) lastQueued = ""; throw error; });
  return writes;
}

export function queueDeviceState() {
  void persistDeviceState().catch(() => { /* The UI retains its in-memory and webview checkpoint. */ });
}
