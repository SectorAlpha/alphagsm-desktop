import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);
import { BackupsPage } from "./BackupsPage";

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
        { id: "cs2-west", path: "/home/user/.alphagsm/conf/cs2-west.json" },
      ],
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("../demo/scenarios", () => ({
  useScreenshotScenario: () => null,
}));

vi.mock("../jobs/useJobStream", () => ({
  useJobStream: () => ({
    state: { job: null, isRunning: false },
    startServerJob: vi.fn(),
    startCreateJob: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

describe("BackupsPage", () => {
  it("renders backup controls before the decorative banner", () => {
    render(
      <MemoryRouter>
        <BackupsPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Backups" })).toBeInTheDocument();
    expect(screen.getAllByText("Data Safety").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("heading", { name: "Server Backups" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Server" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Backup archive" })).toBeInTheDocument();
    expect(screen.getByRole("button", {name:"Run Backup"}).compareDocumentPosition(screen.getByLabelText("Backups page banner")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("disables backup and restore in browser mode with an informational note", () => {
    render(
      <MemoryRouter>
        <BackupsPage />
      </MemoryRouter>,
    );

    const backupButtons = screen.getAllByRole("button", { name: /Run Backup/i });
    expect(backupButtons[0]).toBeDisabled();
    const restoreButtons = screen.getAllByRole("button", { name: /Run Restore/i });
    expect(restoreButtons[0]).toBeDisabled();
    expect(screen.getAllByText(/Backup operations require the desktop app/i).length).toBeGreaterThanOrEqual(1);
  });
});
