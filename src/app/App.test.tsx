import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const remoteAccessState = vi.hoisted(() => ({
  controllerConfigured: false,
  desktop: true,
}));

vi.mock("../platform/runtime", () => ({
  isTauriRuntime: () => remoteAccessState.desktop,
  isBrowserRuntime: () => !remoteAccessState.desktop,
  detectRuntimeSurface: () => remoteAccessState.desktop ? "tauri" : "browser",
}));

vi.mock("../platform/useRemoteAccessState", () => ({
  useRemoteAccessState: () => ({
    controllerConfigured: remoteAccessState.controllerConfigured,
    remoteAuthAvailable: true,
    sessionReady: true,
    session: null,
    enabled: false,
  }),
}));

vi.mock("../features/setup/deviceState", () => ({ persistDeviceState: vi.fn(async () => undefined) }));

import App from "./App";
import { saveSetupDraft } from "../features/setup/setupDraft";

afterEach(() => {
  cleanup();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.restoreAllMocks();
});

beforeEach(() => {
  remoteAccessState.controllerConfigured = false;
  remoteAccessState.desktop = true;
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

function renderApp() {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
}

describe("App shell", () => {
  it("identifies browser access without claiming local operations are active", () => {
    remoteAccessState.desktop = false;
    renderApp();

    const operatingScope = screen.getByRole("region", { name: "Operating scope" });
    expect(within(operatingScope).getByText("Browser · remote only")).toBeInTheDocument();
    expect(within(operatingScope).queryByText("Local active")).not.toBeInTheDocument();
    expect(within(operatingScope).getByText(/local operations require the desktop app/i)).toBeInTheDocument();
  });

  it("surfaces a saved desktop setup from the library after reopening", () => {
    saveSetupDraft({ destination: "local", moduleId: "tf2", desiredName: "Friday", instanceId: "friday", step: "prepare" });
    renderApp();
    expect(screen.getByRole("link", { name: "Continue setup" })).toHaveAttribute("href", "/setup?game=tf2");
  });

  it("starts a new page at the top after navigation", () => {
    renderApp();
    vi.mocked(window.scrollTo).mockClear();

    fireEvent.click(screen.getByRole("link", { name: "Overview" }));

    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("scrolls to a linked section after the destination page renders", () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    render(
      <MemoryRouter initialEntries={["/overview?scenario=local"]}>
        <App />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("link", { name: "Connect machine" }));

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.instances[0]).toHaveAttribute("id", "ssh-machines");
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("opens the library and exposes browsing and downloads in primary navigation", async () => {
    render(<MemoryRouter initialEntries={["/?scenario=local"]}><App /></MemoryRouter>);
    const nav = within(screen.getByRole("navigation", { name: "Primary" }));
    expect(nav.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "Server Library" })).toBeVisible();
    expect(nav.getByRole("link", { name: /downloads & activity/i })).toHaveAttribute("href", "/jobs?scenario=local");
    fireEvent.click(nav.getByRole("link", { name: "Browse games" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: /browse games/i })).toBeVisible());
    expect(nav.getByRole("link", { name: "Browse games" })).toHaveAttribute("aria-current", "page");
    for (const name of ["Computer setup", "Machines", "Backups", "Mods & Plugins", "Runtime & Config", "Session & Auth", "Overview"]) {
      expect(nav.getByRole("link", { name })).toBeInTheDocument();
    }
  });

  it("shows the remote-first operating scope when the controller path is configured", () => {
    remoteAccessState.controllerConfigured = true;
    localStorage.setItem("alphagsm.serverFleet.scope", "remote");

    renderApp();

    const operatingScope = screen.getByRole("region", { name: "Operating scope" });

    expect(within(operatingScope).getByText("Desktop")).toBeInTheDocument();
    expect(within(operatingScope).getByText("Remote active")).toBeInTheDocument();
  });

  it("restores light mode from local storage", async () => {
    localStorage.setItem("alphagsm.theme", "light");

    renderApp();

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("light");
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /toggle colour theme/i })).toHaveTextContent(
        "Dark mode",
      );
    });
  });

  it("toggles between dark and light mode", async () => {
    renderApp();

    const themeToggle = screen.getByRole("button", { name: /toggle colour theme/i });

    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem("alphagsm.theme")).toBeNull();

    fireEvent.click(themeToggle);

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("light");
    });
    expect(localStorage.getItem("alphagsm.theme")).toBe("light");
    await waitFor(() => {
      expect(themeToggle).toHaveTextContent("Dark mode");
    });

    fireEvent.click(themeToggle);

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBeUndefined();
    });
    expect(localStorage.getItem("alphagsm.theme")).toBeNull();
    await waitFor(() => {
      expect(themeToggle).toHaveTextContent("Light mode");
    });
  });
});
