import {
  createUnsupportedLocalEnvironment,
  type AppCapabilities,
  type AppMode,
  type LocalEnvironment,
  type RuntimeSurface,
} from "../domain/models";
import { detectRuntimeSurface } from "./runtime";

export type ResolveCapabilitiesOptions = {
  runtime?: RuntimeSurface;
  localEnvironment?: Partial<LocalEnvironment>;
};

function createDesktopLocalEnvironment(): LocalEnvironment {
  return {
    supported: true,
    alphagsmInstalled: false,
    configAccessible: false,
    dockerAvailable: false,
    runtimeBackend: "unknown",
    issues: [],
  };
}

export function resolveDefaultAppMode(runtime: RuntimeSurface): AppMode {
  return runtime === "tauri" ? "desktop-local" : "web-remote-mock";
}

function normalizeModeForRuntime(
  mode: AppMode,
  runtime: RuntimeSurface,
): AppMode {
  if (runtime === "browser" && mode === "desktop-local") {
    return "web-remote-mock";
  }

  return mode;
}

export function resolveAppCapabilities(
  mode: AppMode,
  options: ResolveCapabilitiesOptions = {},
): AppCapabilities {
  const runtime = options.runtime ?? detectRuntimeSurface();
  const normalizedMode = normalizeModeForRuntime(mode, runtime);
  const baseLocalEnvironment =
    normalizedMode === "desktop-local"
      ? createDesktopLocalEnvironment()
      : createUnsupportedLocalEnvironment();
  const localEnvironment =
    normalizedMode === "desktop-local"
      ? {
          ...baseLocalEnvironment,
          ...options.localEnvironment,
        }
      : baseLocalEnvironment;

  const localEnabled =
    normalizedMode === "desktop-local" &&
    runtime === "tauri" &&
    localEnvironment.supported;

  return {
    mode: normalizedMode,
    runtime,
    localEnabled,
    remoteEnabled: true,
    usesRemoteMocks: true,
    localEnvironment,
  };
}
