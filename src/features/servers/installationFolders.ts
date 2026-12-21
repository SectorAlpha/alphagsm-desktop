import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../platform/runtime";

type FolderPreference = { folder: string };
function desktop() {
  if (!isTauriRuntime()) throw new Error("Installation folders are available in the desktop app.");
}
export async function getInstallationFolder(nodeId: string | null): Promise<FolderPreference> {
  desktop();
  return invoke("get_installation_folder", { nodeId });
}
export async function saveInstallationFolder(nodeId: string | null, folder: string): Promise<FolderPreference> {
  desktop();
  return invoke("save_installation_folder", { nodeId, folder });
}
export async function chooseInstallationFolder(initial: string | null): Promise<string | null> {
  desktop();
  return invoke("choose_installation_folder", { initial });
}

export function validInstallationFolder(folder: string, remote: boolean, allowRoot = true): boolean {
  if (!folder.trim() || /[\x00-\x1f\x7f]/.test(folder)) return false;
  if (!(remote ? folder.startsWith("/") : /^(\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(folder))) return false;
  if (!allowRoot && (/^[\\/]+$/.test(folder) || /^[A-Za-z]:[\\/]*$/.test(folder) || /^\\\\[^\\]+\\[^\\]+\\*$/.test(folder))) return false;
  return !folder.split(remote ? /\// : /[\\/]/).some((part) => part === "." || part === "..");
}

export function installationPath(root: string, serverId: string): string {
  const windowsPath = /^[A-Za-z]:[\\/]|^\\\\/.test(root);
  const separator = /^[A-Za-z]:\\|^\\\\/.test(root) ? "\\" : "/";
  return `${root.replace(windowsPath ? /[\\/]+$/ : /\/+$/, "")}${separator}${serverId}`;
}
