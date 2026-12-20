import { isTauriRuntime } from "../../platform/runtime";
import { persistPreference } from "./preferenceStorage";

const STORAGE_KEY = "alphagsm.desktopPreferences";
export const DESKTOP_PREFERENCES_CHANGED = "alphagsm:desktop-preferences-changed";
export const CHECK_DESKTOP_UPDATES = "alphagsm:check-desktop-updates";
export type DesktopPreferences = { automaticUpdates: boolean };

export function readDesktopPreferences(): DesktopPreferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (value && typeof value === "object" && "automaticUpdates" in value && typeof value.automaticUpdates === "boolean") {
      return { automaticUpdates: value.automaticUpdates };
    }
  } catch { /* Missing or damaged settings use the default. */ }
  return { automaticUpdates: true };
}

export function saveDesktopPreferences(preferences: DesktopPreferences): Promise<void> {
  if (!isTauriRuntime()) return Promise.reject(new Error("Desktop preferences require the desktop app."));
  const automaticUpdates = preferences.automaticUpdates;
  if (typeof automaticUpdates !== "boolean") return Promise.reject(new Error("Choose whether to check for updates automatically."));
  return persistPreference(STORAGE_KEY, JSON.stringify({ automaticUpdates }), true).then(() => {
    window.dispatchEvent(new CustomEvent(DESKTOP_PREFERENCES_CHANGED));
  });
}
