import { queueDeviceState } from "../setup/deviceState";
import { useMemo, useSyncExternalStore } from "react";
import { serverIdentity, type ServerSource } from "./serverTargets";
const storageKey = "alphagsm.serverDisplayNames";
const changedEvent = "alphagsm:server-display-names-changed";
function snapshot() { try { return localStorage.getItem(storageKey) ?? "{}"; } catch { return "{}"; } }
function parse(value: string): Record<string, string> {
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, name]) => typeof name === "string" && name.trim().length > 0 && name.length <= 160)) as Record<string, string>;
  } catch { return {}; }
}
export function loadServerDisplayNames() { return parse(snapshot()); }
export function saveServerDisplayName(target: ServerSource, serverId: string, name: string) {
  const label = name.trim().slice(0, 160);
  if (!label) return;
  try {
    localStorage.setItem(storageKey, JSON.stringify({ ...loadServerDisplayNames(), [serverIdentity(target, serverId)]: label }));
    queueDeviceState();
    window.dispatchEvent(new Event(changedEvent));
  } catch { /* An optional display preference must not interrupt server jobs. */ }
}
export function getServerDisplayName(target: ServerSource, serverId: string, fallback = serverId) {
  return loadServerDisplayNames()[serverIdentity(target, serverId)] ?? fallback;
}
function subscribe(notify: () => void) {
  window.addEventListener(changedEvent, notify);
  window.addEventListener("storage", notify);
  return () => { window.removeEventListener(changedEvent, notify); window.removeEventListener("storage", notify); };
}
export function useServerDisplayNames() {
  const raw = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => parse(raw), [raw]);
}
