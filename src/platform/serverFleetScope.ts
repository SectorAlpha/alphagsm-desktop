import { startTransition, useState } from "react";

export type ServerFleetScope = "local" | "remote";

const SERVER_FLEET_SCOPE_STORAGE_KEY = "alphagsm.serverFleet.scope";

function normalizeServerFleetScope(value: string | null | undefined): ServerFleetScope {
  return value === "remote" ? "remote" : "local";
}

export function getStoredServerFleetScope(): ServerFleetScope {
  if (typeof window === "undefined") {
    return "local";
  }

  try {
    return normalizeServerFleetScope(window.localStorage.getItem(SERVER_FLEET_SCOPE_STORAGE_KEY));
  } catch {
    return "local";
  }
}

export function persistServerFleetScope(scope: ServerFleetScope): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(SERVER_FLEET_SCOPE_STORAGE_KEY, scope);
  } catch {
    // Ignore storage failures so fleet selection still works for the current render.
  }
}

export function useServerFleetScope() {
  const [scope, setScopeState] = useState<ServerFleetScope>(() => getStoredServerFleetScope());

  function setScope(nextScope: ServerFleetScope) {
    persistServerFleetScope(nextScope);
    startTransition(() => {
      setScopeState(nextScope);
    });
  }

  return { scope, setScope };
}