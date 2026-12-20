import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

const keys = ["alphagsm.guidedSetupDrafts", "alphagsm.serverDisplayNames",
  "alphagsm.pendingJobs.v1", "alphagsm.jobHistory", "alphagsm.desktopPreferences", "alphagsm.theme"] as const;
let writes = Promise.resolve();
let lastSaved = "";
export type DevicePreferencePatch = {
  key: "alphagsm.desktopPreferences" | "alphagsm.theme";
  value: string | null;
};

/** Hydrate before importing the app, so job recovery sees saved checkpoints. */
export async function hydrateDeviceState() {
  if (!isTauriRuntime()) return;
  const saved = await invoke<Record<string, string>>("load_guided_state");
  for (const key of keys) {
    if (typeof saved[key] === "string") localStorage.setItem(key, saved[key]);
  }
}

function snapshotDeviceState(): Record<string, string> {
  return Object.fromEntries(keys.flatMap((key) => {
    const value = localStorage.getItem(key);
    return value === null ? [] : [[key, value]];
  }));
}

function commitPreference(patch: DevicePreferencePatch) {
  if (patch.value === null) localStorage.removeItem(patch.key);
  else localStorage.setItem(patch.key, patch.value);
}

/** One queue owns snapshots and preference commits, including background job checkpoints. */
export function persistDeviceState(patch?: DevicePreferencePatch): Promise<void> {
  if (!isTauriRuntime()) return Promise.resolve();
  if (patch && ((patch.key !== "alphagsm.desktopPreferences" && patch.key !== "alphagsm.theme")
    || (patch.value !== null && typeof patch.value !== "string"))) {
    return Promise.reject(new Error("Only nonsecret desktop preferences can be changed here."));
  }
  // Copy the patch before queuing so its caller cannot change an in-flight transaction.
  const preference = patch ? { ...patch } : undefined;
  const operation = writes.catch(() => undefined).then(async () => {
    const previousValues = snapshotDeviceState();
    const values = { ...previousValues };
    if (preference) {
      if (preference.value === null) delete values[preference.key];
      else values[preference.key] = preference.value;
    }
    const serialized = JSON.stringify(values);
    if (serialized !== lastSaved) await invoke<void>("save_guided_state", { values });
    if (preference && preference.value !== (previousValues[preference.key] ?? null)) {
      try { commitPreference(preference); }
      catch (localFailure) {
        // Native accepted the candidate but the webview could not commit it. Restore the
        // prior snapshot before any queued background save or preference can proceed.
        try {
          await invoke<void>("save_guided_state", { values: previousValues });
          lastSaved = JSON.stringify(previousValues);
        } catch (rollbackFailure) {
          lastSaved = "";
          throw new Error(`The preference could not be stored locally, and restoring the native settings failed: ${String(rollbackFailure)}`);
        }
        throw localFailure;
      }
    }
    lastSaved = serialized;
  });
  writes = operation;
  return operation;
}

export function queueDeviceState() {
  void persistDeviceState().catch(() => { /* The UI retains its in-memory and webview checkpoint. */ });
}
