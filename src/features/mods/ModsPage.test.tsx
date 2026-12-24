import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);
import { ModsPage } from "./ModsPage";

const { native, runModMock } = vi.hoisted(() => ({
  native: { value: false },
  runModMock: vi.fn(),
}));

afterEach(() => {
  native.value = false;
  runModMock.mockReset();
});

vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => native.value }));
vi.mock("../local/api", () => ({
  readLocalServerModState: vi.fn(),
  runLocalServerModuleCommand: runModMock,
}));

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

  function renderNative() {
    native.value = true;
    render(
      <MemoryRouter>
        <ModsPage />
      </MemoryRouter>,
    );
  }

  it("says why a mod command failed and keeps its stderr", async () => {
    runModMock.mockResolvedValue({ success: false, exitCode: 1, stdout: "Applying mods\n", stderr: "Error running command\n'dir'\n" });
    renderNative();
    fireEvent.click(screen.getByRole("button", { name: "Apply Mods" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This server isn't set up yet. Run Download & set up first.");
    expect(alert).not.toHaveTextContent("exit code");
    expect(screen.getByLabelText("Console output")).toHaveTextContent("Applying mods Error running command 'dir'");
  });

  it("shows the reason when a mod command cannot be run at all", async () => {
    runModMock.mockRejectedValue("AlphaGSM was not found.");
    renderNative();
    fireEvent.click(screen.getByRole("button", { name: "List Mods" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("AlphaGSM was not found.");
  });

  it("gives the exit code and a next step when a failed command says nothing", async () => {
    runModMock.mockResolvedValue({ success: false, exitCode: 3, stdout: "", stderr: "" });
    renderNative();
    fireEvent.click(screen.getByRole("button", { name: "Apply Mods" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Run Doctor on this server or check the AlphaGSM logs.");
    expect(screen.getByText("mod apply (failed, exit code 3)")).toBeVisible();
  });
});
