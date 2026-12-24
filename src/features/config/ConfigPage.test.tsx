import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigPage } from "./ConfigPage";

afterEach(cleanup);

const { readLocalConfigMock, writeLocalConfigMock } = vi.hoisted(() => ({
  readLocalConfigMock: vi.fn(),
  writeLocalConfigMock: vi.fn(),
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
      systemConfig: {
        scope: "system",
        path: "/workspace/AlphaGSM/alphagsm.conf",
        exists: true,
        contents: "",
        readError: null,
      },
      userConfig: {
        scope: "user",
        path: "/home/user/.alphagsm/alphagsm.conf",
        exists: true,
        contents: "",
        readError: null,
      },
      serverDataPath: "/home/user/.alphagsm/conf",
      servers: [],
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("../local/api", () => ({
  readLocalConfig: readLocalConfigMock,
  writeLocalConfig: writeLocalConfigMock,
}));

describe("ConfigPage", () => {
  beforeEach(() => {
    readLocalConfigMock.mockReset();
    writeLocalConfigMock.mockReset();
  });

  it("shows the reason the desktop bridge gives when the config cannot be read", async () => {
    // Tauri rejects with the plain string from `Err(String)`, not an Error.
    readLocalConfigMock.mockRejectedValue("Permission denied (os error 13)");

    render(
      <MemoryRouter>
        <ConfigPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Permission denied \(os error 13\)/)).toBeInTheDocument();
    });
  });

  it("loads and saves the selected config scope", async () => {
    readLocalConfigMock.mockResolvedValue({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "[runtime]\nbackend=docker\n",
      readError: null,
    });
    writeLocalConfigMock.mockResolvedValue({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "[runtime]\nbackend=subprocess\n",
      readError: null,
    });

    render(
      <MemoryRouter>
        <ConfigPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Configuration Surface")).toBeInTheDocument();
    expect(screen.getByText("Local Runtime Controls")).toBeInTheDocument();

    await waitFor(() => {
      expect(readLocalConfigMock).toHaveBeenCalledWith("user");
    });

    const editor = screen.getByLabelText("AlphaGSM config contents");
    fireEvent.change(editor, {
      target: { value: "[runtime]\nbackend=subprocess\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save config" }));

    await waitFor(() => {
      expect(writeLocalConfigMock).toHaveBeenCalledWith(
        "user",
        "[runtime]\nbackend=subprocess\n",
      );
    });

    await waitFor(() => {
      expect(screen.getByText("User config saved.")).toBeInTheDocument();
    });
  });
});