import { createContext, useContext } from "react";

export type AppTheme = "dark" | "light";

export const AppThemeContext = createContext<AppTheme>("dark");

export function useAppTheme() {
  return useContext(AppThemeContext);
}