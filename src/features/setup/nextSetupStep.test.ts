import { describe, expect, it } from "vitest";
import { nextSetupStep } from "./nextSetupStep";

describe("setup actions", () => {
  it("offers checks while unknown and blocks unsupported targets before installing", () => {
    expect(nextSetupStep([])).toBe("checkAgain");
    expect(nextSetupStep([
      { id: "runtime", state: "needsInstall", action: "prepareRuntime", message: "Install software" },
      { id: "host", state: "unavailable", message: "Unsupported computer" },
    ])).toBe("chooseAnotherComputer");
  });
  it("requires the daemon to be running before continuing", () => {
    expect(nextSetupStep([
      { id: "runtime", state: "ready", message: "Software ready" },
      { id: "backend", state: "needsUser", action: "startBackend", message: "Start Docker" },
    ])).toBe("startBackend");
    expect(nextSetupStep([{ id: "backend", state: "ready", message: "Backend ready" }])).toBe("continue");
  });
});
