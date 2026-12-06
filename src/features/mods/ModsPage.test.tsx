import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);
import { ModsPage } from "./ModsPage";

vi.mock("../local/useLocalEnvironment", () => ({
  useLocalEnvironment: () => ({
    status: "ready",
    environment: {
      supported: true,
      alphagsmInstalled: true,
      configAccessible: true,
      dockerAvailable: true,
      runtimeBackend: "docker",
      issues: [],
      alphagsmRoot: "/workspace/AlphaGSM",
      systemConfig: { scope: "system", path: "/workspace/AlphaGSM/alphagsm.conf", exists: true, contents: "", readError: null },
      userConfig: { scope: "user", path: "/home/user/.alphagsm/alphagsm.conf", exists: true, contents: "", readError: null },
      serverDataPath: "/home/user/.alphagsm/conf",
      servers: [
        { id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json" },
      ],
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
  }),
}));

const mockModState = {
  serverId: "tf2-main",
  moduleId: "tf2",
  supportsMod: true,
  enabled: true,
  autoapply: true,
  desired: { curated: [], url: [], gamebanana: [], moddb: [], workshop: [] },
  installed: [],
  lastApply: "success" as const,
  errors: [],
};

vi.mock("../demo/scenarios", () => ({
  useScreenshotScenario: () => ({
    name: "local",
    localEnvironmentState: {
      status: "ready",
      environment: {
        supported: true,
        alphagsmInstalled: true,
        configAccessible: true,
        dockerAvailable: true,
        runtimeBackend: "docker",
        issues: [],
        alphagsmRoot: "/workspace/AlphaGSM",
        systemConfig: { scope: "system", path: "/workspace/AlphaGSM/alphagsm.conf", exists: true, contents: "", readError: null },
        userConfig: { scope: "user", path: "/home/user/.alphagsm/alphagsm.conf", exists: true, contents: "", readError: null },
        serverDataPath: "/home/user/.alphagsm/conf",
        servers: [{ id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json" }],
      },
      error: null,
      refresh: vi.fn().mockResolvedValue(undefined),
    },
    serverModState: { "tf2-main": mockModState },
    remoteServers: [],
  }),
}));

describe("ModsPage", () => {
  it("renders the mods page with server selector and mod state", () => {
    render(
      <MemoryRouter>
        <ModsPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Mod Management" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Mods & Plugins" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Server" })).toBeInTheDocument();
  });

  it("shows mod state details from the scenario", () => {
    render(
      <MemoryRouter>
        <ModsPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Mod supported")).toBeInTheDocument();
    expect(screen.getByText("Auto-apply on")).toBeInTheDocument();
    expect(screen.getByText(/Last apply: success/i)).toBeInTheDocument();
  });

  it("shows mod action buttons disabled in browser mode", () => {
    render(
      <MemoryRouter>
        <ModsPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "List Mods" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Apply Mods" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cleanup Mods" })).toBeDisabled();
  });
});
