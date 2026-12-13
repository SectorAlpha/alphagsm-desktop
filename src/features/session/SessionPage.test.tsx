import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getRemoteApiBaseUrl, rememberControllerBaseUrl } from "../../platform/remoteApi";
import { loginToAlphaPlatform, logoutRemoteAuthSession } from "../../platform/remoteAuth";
import { SessionPage } from "./SessionPage";

afterEach(() => {
  cleanup();
  rememberControllerBaseUrl("");
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

const sessionFixture = vi.hoisted(() => ({
  remoteAuthAvailable: true,
  sessionReady: true,
  session: null as {
    accessToken: string;
    refreshToken: string;
    source: "runtime" | "env";
  } | null,
}));

const { defaultInvoke, invokeMock } = vi.hoisted(() => {
  const defaultInvoke = async (command: string, args?: { baseUrl?: string }) => {
    if (command === "read_controller_base_url") {
      return "";
    }
    if (command === "write_controller_base_url") {
      const baseUrl = args?.baseUrl ?? "";
      return baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
    }
    throw new Error(command);
  };
  return { defaultInvoke, invokeMock: vi.fn(defaultInvoke) };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: { baseUrl?: string }) => invokeMock(command, args),
}));

vi.mock("../../platform/remoteAuth", () => ({
  getAlphaPlatformBaseUrl: () => "https://alpha.example",
  loginToAlphaPlatform: vi.fn(),
  logoutRemoteAuthSession: vi.fn(),
}));

vi.mock("../../platform/useRemoteAccessState", () => ({
  useRemoteAccessState: () => ({
    controllerConfigured: true,
    remoteAuthAvailable: sessionFixture.remoteAuthAvailable,
    sessionReady: sessionFixture.sessionReady,
    session: sessionFixture.session,
    enabled: sessionFixture.session !== null,
  }),
}));

describe("SessionPage", () => {
  beforeEach(() => {
    sessionFixture.remoteAuthAvailable = true;
    sessionFixture.sessionReady = true;
    sessionFixture.session = null;
    invokeMock.mockReset();
    invokeMock.mockImplementation(defaultInvoke);
    vi.mocked(loginToAlphaPlatform).mockReset();
    vi.mocked(logoutRemoteAuthSession).mockReset();
  });

  it("renders the sign-in form when no remote session is active", () => {
    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Remote Session" })).toBeInTheDocument();
    expect(screen.getByText("Signed out")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Server Selection Mode" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Local desktop" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Sign in to Sector Alpha" })).toBeInTheDocument();
  });

  it("renders the active session state when a remote session exists", () => {
    sessionFixture.session = {
      accessToken: "access-token",
      refreshToken: "refresh-token",
      source: "runtime",
    };

    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Authenticated")).toBeInTheDocument();
    expect(screen.getByText("Desktop session loaded from secure runtime storage")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("stores the preferred server selection scope", () => {
    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Remote controller" }));

    expect(window.localStorage.getItem("alphagsm.serverFleet.scope")).toBe("remote");
    expect(screen.getByRole("button", { name: "Remote controller" })).toHaveAttribute("aria-pressed", "true");
  });

  it("saves the controller URL and shows the stored value", async () => {
    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    const input = screen.getByRole("textbox", { name: "Controller URL" });
    await waitFor(() => {
      expect(input).toHaveValue("");
    });

    fireEvent.change(input, { target: { value: "https://controller.example/" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith("write_controller_base_url", {
        baseUrl: "https://controller.example/",
      });
      expect(screen.getByText("https://controller.example")).toBeInTheDocument();
    });
  });

  it("requires a username and password for Sector Alpha sign-in", async () => {
    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    fireEvent.submit(screen.getByRole("button", { name: "Sign in to Sector Alpha" }).closest("form")!);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Username and password are required for Sector Alpha sign-in.",
      );
    });
    expect(loginToAlphaPlatform).not.toHaveBeenCalled();
  });

  it("confirms Sector Alpha sign-in with the account name", async () => {
    vi.mocked(loginToAlphaPlatform).mockResolvedValue({
      accessToken: "",
      refreshToken: "",
      accountName: "operator",
      source: "runtime",
    });

    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Username" }), {
      target: { value: "operator" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "secret" },
    });
    fireEvent.submit(screen.getByRole("button", { name: "Sign in to Sector Alpha" }).closest("form")!);

    await waitFor(() => {
      expect(screen.getByText("Signed in to Sector Alpha as operator.")).toBeInTheDocument();
    });
    expect(loginToAlphaPlatform).toHaveBeenCalledWith({
      username: "operator",
      password: "secret",
    });
  });

  it("does not claim sign-out when desktop logout fails", async () => {
    sessionFixture.session = {
      accessToken: "",
      refreshToken: "",
      source: "runtime",
    };
    vi.mocked(logoutRemoteAuthSession).mockRejectedValue(new Error("keyring locked"));

    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("keyring locked");
    });
    expect(
      screen.queryByText("Signed out from Alpha Platform for remote controller access."),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
  });

  it("says Sector Alpha when sign-in fails with a non-Error", async () => {
    vi.mocked(loginToAlphaPlatform).mockRejectedValue("offline");
    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "Username" }), {
      target: { value: "operator" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Sector Alpha" }));

    expect(await screen.findByText("Sector Alpha sign-in failed.")).toBeInTheDocument();
  });

  it("does not put a controller URL read back after save", async () => {
    (window as Window & { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__ = {};
    let release: (value: string) => void = () => {};
    invokeMock.mockImplementation((command: string, args?: { baseUrl?: string }) => {
      if (command === "read_controller_base_url") {
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      }
      return defaultInvoke(command, args);
    });

    render(
      <MemoryRouter>
        <SessionPage />
      </MemoryRouter>,
    );

    const input = screen.getByRole("textbox", { name: "Controller URL" });
    fireEvent.change(input, { target: { value: "https://controller.example/" } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() => {
      expect(screen.getByText("https://controller.example")).toBeInTheDocument();
    });
    expect(input).toHaveValue("https://controller.example");

    release("https://old.example");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(input).toHaveValue("https://controller.example");
    expect(getRemoteApiBaseUrl()).toBe("https://controller.example");
    expect(screen.queryByText("https://old.example")).not.toBeInTheDocument();
  });
});
