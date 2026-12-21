import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const RELEASES_URL = "https://github.com/SectorAlpha/alphagsm-desktop/releases/latest";
export type DesktopUpdateStatus = {
  currentVersion: string;
  installationMode: "automatic" | "manual";
  busyReason: string | null;
};
export type DesktopUpdate = { version: string; notes: string | null };
export type UpdateProgress = { phase: "downloading" | "verifying"; downloaded: number; total: number | null };
export const getDesktopUpdateStatus = () => invoke<DesktopUpdateStatus>("desktop_update_status");
export const checkDesktopUpdate = () => invoke<DesktopUpdate | null>("check_desktop_update");
export const downloadDesktopUpdate = () => invoke<void>("download_desktop_update");
export const openDesktopReleasePage = () => invoke<void>("open_desktop_release_page");
export const installDesktopUpdate = () => invoke<void>("install_desktop_update");
export const listenDesktopUpdateProgress = (handler: (progress: UpdateProgress) => void) =>
  listen<UpdateProgress>("desktop-update:progress", event => handler(event.payload));
