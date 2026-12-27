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
      modifiedMs: 1700000000000,
    });
    writeLocalConfigMock.mockResolvedValue({
      file: {
        scope: "user",
        path: "/home/user/.alphagsm/alphagsm.conf",
        exists: true,
        contents: "[runtime]\nbackend=subprocess\n",
        readError: null,
        modifiedMs: 1700000000500,
      },
      warnings: [],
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
        1700000000000,
      );
    });

    await waitFor(() => {
      expect(screen.getByText("User config saved.")).toBeInTheDocument();
    });
  });

  it("save is disabled when the config failed to load", async () => {
    readLocalConfigMock.mockRejectedValue("stream did not contain valid UTF-8");

    render(
      <MemoryRouter>
        <ConfigPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/stream did not contain valid UTF-8/)).toBeInTheDocument();
    });

    const saveButton = screen.getByRole("button", { name: "Save config" });
    expect(saveButton).toBeDisabled();
    fireEvent.click(saveButton);
    expect(writeLocalConfigMock).not.toHaveBeenCalled();
    expect(screen.queryByText("User config saved.")).not.toBeInTheDocument();
  });

  it("save is disabled when the config file reports a read error", async () => {
    readLocalConfigMock.mockResolvedValue({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "",
      readError: "Permission denied (os error 13)",
      modifiedMs: null,
    });

    render(
      <MemoryRouter>
        <ConfigPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText(/Permission denied \(os error 13\)/)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Save config" })).toBeDisabled();
  });

  it("save shows validation warnings", async () => {
    readLocalConfigMock.mockResolvedValue({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "[runtime]\nbackend = docker\n",
      readError: null,
      modifiedMs: 1700000000000,
    });
    writeLocalConfigMock.mockResolvedValue({
      file: {
        scope: "user",
        path: "/home/user/.alphagsm/alphagsm.conf",
        exists: true,
        contents: "[runtime]\nbackend = dokcer\n",
        readError: null,
        modifiedMs: 1700000000900,
      },
      warnings: [
        "[runtime] backend is 'dokcer', but AlphaGSM expects one of: process, docker.",
      ],
    });

    render(
      <MemoryRouter>
        <ConfigPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText("AlphaGSM config contents")).toHaveValue(
        "[runtime]\nbackend = docker\n",
      );
    });

    fireEvent.change(screen.getByLabelText("AlphaGSM config contents"), {
      target: { value: "[runtime]\nbackend = dokcer\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save config" }));

    await waitFor(() => {
      expect(screen.getByText("User config saved.")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText(/backend is 'dokcer'/)).toBeInTheDocument();
    });
    expect(writeLocalConfigMock).toHaveBeenCalledWith(
      "user",
      "[runtime]\nbackend = dokcer\n",
      1700000000000,
    );
  });

  it("shows the conflict and lets the user reload when the file changed on disk", async () => {
    readLocalConfigMock.mockResolvedValue({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "[runtime]\nbackend = docker\n",
      readError: null,
      modifiedMs: 1700000000000,
    });
    writeLocalConfigMock.mockRejectedValue(
      "Config changed on disk since it was opened. Reload before saving.",
    );

    render(
      <MemoryRouter>
        <ConfigPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(readLocalConfigMock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Save config" })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole("button", { name: "Save config" }));

    await waitFor(() => {
      expect(
        screen.getByText("Config changed on disk since it was opened. Reload before saving."),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Reload from disk" }));
    await waitFor(() => {
      expect(readLocalConfigMock).toHaveBeenCalledTimes(2);
    });
  });

  it("asks before Reload from disk discards unsaved edits, and not when nothing changed", async () => {
    readLocalConfigMock.mockReset().mockResolvedValue({
      scope: "user",
      path: "/home/user/.alphagsm/alphagsm.conf",
      exists: true,
      contents: "[runtime]\nbackend = docker\n",
      readError: null,
      modifiedMs: 1700000000000,
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      render(<MemoryRouter><ConfigPage /></MemoryRouter>);
      const editor = await screen.findByLabelText("AlphaGSM config contents");
      await waitFor(() => expect(editor).toHaveValue("[runtime]\nbackend = docker\n"));
      await waitFor(() => expect(screen.getByRole("button", { name: "Reload from disk" })).toBeEnabled());

      fireEvent.click(screen.getByRole("button", { name: "Reload from disk" }));
      await waitFor(() => expect(readLocalConfigMock).toHaveBeenCalledTimes(2));
      expect(confirm).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.getByRole("button", { name: "Reload from disk" })).toBeEnabled());

      fireEvent.change(editor, { target: { value: "[runtime]\nbackend = subprocess\n" } });
      fireEvent.click(screen.getByRole("button", { name: "Reload from disk" }));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(editor).toHaveValue("[runtime]\nbackend = subprocess\n");
      expect(readLocalConfigMock).toHaveBeenCalledTimes(2);

      confirm.mockReturnValue(true);
      fireEvent.click(screen.getByRole("button", { name: "Reload from disk" }));
      await waitFor(() => expect(readLocalConfigMock).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(editor).toHaveValue("[runtime]\nbackend = docker\n"));
    } finally {
      confirm.mockRestore();
    }
  });
});
