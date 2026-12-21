import { useCallback, useEffect, useSyncExternalStore } from "react";
import { isTauriRuntime } from "../../platform/runtime";
import { inspectServerTelemetry, type TelemetrySnapshot, type TelemetryTarget } from "./serverTelemetry";
import { serverIdentity } from "./serverTargets";

let snapshots: Record<string, TelemetrySnapshot> = {};
const listeners = new Set<() => void>();
const watchers = new Map<string, number>();
const pending = new Map<string, Promise<void>>();
const queue: Array<() => void> = [];
let running = 0;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => snapshots;
function update(key: string, value: TelemetrySnapshot) {
  snapshots = { ...snapshots, [key]: value };
  listeners.forEach((notify) => notify());
}
function drain() {
  while (running < 3 && queue.length) {
    running++;
    queue.shift()!();
  }
}
function check(target: TelemetryTarget): Promise<void> {
  const key = serverIdentity(target.source, target.id);
  const existing = pending.get(key);
  if (existing) return existing;
  const request = new Promise<void>((resolve) => {
    queue.push(() => {
      if (!watchers.has(key)) {
        pending.delete(key);
        running--;
        resolve();
        drain();
        return;
      }
      if (!snapshots[key]) update(key, { state: "checking", playerCount: null, maxPlayers: null, map: null, checkedAt: 0, error: null });
      void Promise.resolve().then(() => inspectServerTelemetry(target)).then((result) => {
        if (!result || !["online", "offline", "unavailable"].includes(result.state)) throw new Error("Invalid status response");
        update(key, result);
      }).catch(() => update(key, { state: "unavailable", playerCount: null, maxPlayers: null, map: null, checkedAt: Date.now(), error: "Could not check this server. Check the machine connection and retry." })).finally(() => {
        pending.delete(key);
        running--;
        resolve();
        drain();
      });
    });
  });
  pending.set(key, request);
  drain();
  return request;
}

/** Shared, bounded polling for the servers currently displayed by a view. */
export function useServerTelemetry(targets: TelemetryTarget[], enabled = true) {
  const byId = useSyncExternalStore(subscribe, snapshot, snapshot);
  const signature = JSON.stringify(targets.map(({ id, source }) => ({ id, source })));
  const active = enabled && isTauriRuntime();
  const refresh = useCallback(async () => {
    if (!active || document.hidden) return;
    const current = JSON.parse(signature) as TelemetryTarget[];
    await Promise.all(current.map(check));
  }, [signature, active]);
  useEffect(() => {
    if (!active) return;
    const keys = (JSON.parse(signature) as TelemetryTarget[]).map((target) => serverIdentity(target.source, target.id));
    keys.forEach((key) => watchers.set(key, (watchers.get(key) ?? 0) + 1));
    void refresh();
    const interval = window.setInterval(() => { void refresh(); }, 30_000);
    const visible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", visible);
      keys.forEach((key) => {
        const count = (watchers.get(key) ?? 1) - 1;
        if (count) watchers.set(key, count); else watchers.delete(key);
      });
    };
  }, [active, refresh, signature]);
  return { byId, refresh };
}
