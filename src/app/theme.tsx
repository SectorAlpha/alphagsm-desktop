import { persistPreference } from "../features/settings/preferenceStorage";
import { createContext, useContext } from "react";

export type AppTheme = "dark" | "light";

export const AppThemeContext = createContext<AppTheme>("dark");

export function useAppTheme() {
  return useContext(AppThemeContext);
}

export const ThemeActionsContext = createContext<{ setTheme: (theme: AppTheme) => Promise<void> }>({ setTheme: async () => undefined });

export function useThemeActions() {
  return useContext(ThemeActionsContext);
}

/** Save appearance before publishing a successful desktop preference change. */
export function saveThemePreference(theme: AppTheme, durable: boolean): Promise<void> {
  return persistPreference("alphagsm.theme", theme === "light" ? "light" : null, durable);
}
