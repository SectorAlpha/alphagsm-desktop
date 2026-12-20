import { afterEach, describe, expect, it } from "vitest";
import {
  detectRuntimeSurface,
  isBrowserRuntime,
  isTauriRuntime,
} from "./runtime";
import { resolveAppCapabilities } from "./capabilities";

describe("runtime detection", () => {
  const tauriMarker = "__TAURI_INTERNALS__";

  afterEach(() => {
    delete (window as unknown as Window & Record<string, unknown>)[tauriMarker];
  });

  it("detects the default browser runtime", () => {
    expect(detectRuntimeSurface()).toBe("browser");
    expect(isBrowserRuntime()).toBe(true);
    expect(isTauriRuntime()).toBe(false);
  });

  it("detects tauri when the bridge marker is present", () => {
    (window as unknown as Window & Record<string, unknown>)[tauriMarker] = {};

    expect(detectRuntimeSurface()).toBe("tauri");
    expect(isTauriRuntime()).toBe(true);
    expect(isBrowserRuntime()).toBe(false);
  });
});

describe("capability resolution", () => {
  it("enables local operations for desktop-local mode", () => {
    const capabilities = resolveAppCapabilities("desktop-local", {
      runtime: "tauri",
      localEnvironment: {
        alphagsmInstalled: true,
        configAccessible: true,
        dockerAvailable: true,
        supported: true,
      },
    });

    expect(capabilities.mode).toBe("desktop-local");
    expect(capabilities.runtime).toBe("tauri");
    expect(capabilities.localEnabled).toBe(true);
    expect(capabilities.remoteEnabled).toBe(true);
    expect(capabilities.usesRemoteMocks).toBe(true);
    expect(capabilities.localEnvironment.alphagsmInstalled).toBe(true);
  });

  it("disables local operations for web-remote-mock mode", () => {
    const capabilities = resolveAppCapabilities("web-remote-mock", {
      runtime: "browser",
    });

    expect(capabilities.mode).toBe("web-remote-mock");
    expect(capabilities.runtime).toBe("browser");
    expect(capabilities.localEnabled).toBe(false);
    expect(capabilities.remoteEnabled).toBe(true);
    expect(capabilities.usesRemoteMocks).toBe(true);
    expect(capabilities.localEnvironment.supported).toBe(false);
  });

  it("keeps hosted web mode local environment unsupported even if overrides try to enable it", () => {
    const capabilities = resolveAppCapabilities("web-remote-mock", {
      runtime: "browser",
      localEnvironment: {
        supported: true,
        alphagsmInstalled: true,
        configAccessible: true,
        dockerAvailable: true,
        runtimeBackend: "docker",
        issues: [],
      },
    });

    expect(capabilities.mode).toBe("web-remote-mock");
    expect(capabilities.localEnabled).toBe(false);
    expect(capabilities.localEnvironment.supported).toBe(false);
    expect(capabilities.localEnvironment.alphagsmInstalled).toBe(false);
    expect(capabilities.localEnvironment.configAccessible).toBe(false);
    expect(capabilities.localEnvironment.dockerAvailable).toBe(false);
    expect(capabilities.localEnvironment.runtimeBackend).toBe("unknown");
    expect(capabilities.localEnvironment.issues).toContain(
      "Local AlphaGSM operations are unavailable in hosted web mode.",
    );
  });

  it("normalizes desktop-local mode to web-remote-mock on browser runtime", () => {
    const capabilities = resolveAppCapabilities("desktop-local", {
      runtime: "browser",
      localEnvironment: {
        supported: true,
        alphagsmInstalled: true,
      },
    });

    expect(capabilities.mode).toBe("web-remote-mock");
    expect(capabilities.runtime).toBe("browser");
    expect(capabilities.localEnabled).toBe(false);
    expect(capabilities.remoteEnabled).toBe(true);
    expect(capabilities.localEnvironment.supported).toBe(false);
    expect(capabilities.localEnvironment.alphagsmInstalled).toBe(false);
  });
});
