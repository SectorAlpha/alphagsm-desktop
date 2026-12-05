import type { RuntimeSurface } from "../domain/models";

type RuntimeProbe = Record<string, unknown> & {
  window?: Record<string, unknown>;
};

function getRuntimeProbe(probe?: RuntimeProbe): RuntimeProbe {
  if (probe) {
    return probe;
  }

  return globalThis as unknown as RuntimeProbe;
}

export function detectRuntimeSurface(probe?: RuntimeProbe): RuntimeSurface {
  const runtimeProbe = getRuntimeProbe(probe);
  const windowProbe = runtimeProbe.window ?? runtimeProbe;

  if ("__TAURI_INTERNALS__" in windowProbe || "__TAURI__" in windowProbe) {
    return "tauri";
  }

  return "browser";
}

export function isTauriRuntime(probe?: RuntimeProbe): boolean {
  return detectRuntimeSurface(probe) === "tauri";
}

export function isBrowserRuntime(probe?: RuntimeProbe): boolean {
  return detectRuntimeSurface(probe) === "browser";
}
