import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewPage } from "./OverviewPage";

afterEach(cleanup);

const {
  refreshMock,
  environmentState,
  runtimeState,
} = vi.hoisted(() => ({
  runtimeState: { desktop: true },
  refreshMock: vi.fn().mockResolvedValue(undefined),
  environmentState: {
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
    servers: [{ id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json" }],
  },
}));

vi.mock("../../platform/runtime", () => ({
  isTauriRuntime: () => runtimeState.desktop,
  isBrowserRuntime: () => !runtimeState.desktop,
  detectRuntimeSurface: () => runtimeState.desktop ? "tauri" : "browser",
}));

vi.mock("../local/useLocalEnvironment", () => ({
  useLocalEnvironment: () => ({
    status: "ready",
    environment: environmentState,
    error: null,
    refresh: refreshMock,
  }),
}));

const remoteAccessState = vi.hoisted(() => ({
  remoteAuthAvailable: false,
  session: null as { source: "runtime"; accountName: string; accessToken: string; refreshToken: string } | null,
  sessionReady: true,
  controllerConfigured: false,
  enabled: false,
}));
const loginMock = vi.hoisted(() => vi.fn());
const logoutMock = vi.hoisted(() => vi.fn());
const listRemoteServersMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/remoteApi", () => ({
  getRemoteApiBaseUrl: () => "",
  getRemoteApiClient: () => ({ listServers: listRemoteServersMock }),
}));

vi.mock("../../platform/useRemoteAccessState", () => ({
  useRemoteAccessState: () => ({
    controllerConfigured: remoteAccessState.controllerConfigured,
    remoteAuthAvailable: remoteAccessState.remoteAuthAvailable,
    session: remoteAccessState.session,
    sessionReady: remoteAccessState.sessionReady,
    enabled: remoteAccessState.enabled,
  }),
}));

vi.mock("../../platform/remoteAuth", () => ({
  getAlphaPlatformBaseUrl: () => "",
  loginToAlphaPlatform: (...args: unknown[]) => loginMock(...args),
  logoutRemoteAuthSession: (...args: unknown[]) => logoutMock(...args),
}));

describe("OverviewPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    runtimeState.desktop = true;
    remoteAccessState.remoteAuthAvailable = false;
    remoteAccessState.session = null;
    remoteAccessState.sessionReady = true;
    remoteAccessState.controllerConfigured = false;
    remoteAccessState.enabled = false;
    loginMock.mockReset();
    logoutMock.mockReset();
    listRemoteServersMock.mockReset();
    Object.assign(environmentState, {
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
      servers: [{ id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json" }],
    });
    refreshMock.mockClear();
  });

  it("puts fleet and machine navigation before subordinate environment details", () => {
    render(
      <MemoryRouter initialEntries={["/?scenario=local"]}>
        <OverviewPage />
      </MemoryRouter>,
    );

    const fleet = screen.getByRole("link", { name: "View servers" });
    const machine = screen.getByRole("link", { name: "Connect machine" });
    expect(fleet).toHaveAttribute("href", "/servers?scenario=local");
    expect(machine).toHaveAttribute("href", "/nodes?scenario=local#ssh-machines");
    const environmentDetails = screen.getByText("Local environment details").closest("details");
    expect(environmentDetails).not.toHaveAttribute("open");
    expect(fleet.compareDocumentPosition(environmentDetails!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("disables local discovery in a browser without offering local installation", () => {
    runtimeState.desktop = false;
    Object.assign(environmentState, { supported: false, alphagsmInstalled: false });
    render(<MemoryRouter><OverviewPage /></MemoryRouter>);

    expect(screen.getByRole("button", { name: "Refresh discovery" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Set up this computer" })).not.toBeInTheDocument();
    expect(screen.getByText(/local operations require the desktop app/i)).toBeInTheDocument();
  });

  it.each([
    {
      runtime: "browser",
      desktop: false,
      heading: "Remote Command View",
      summary: "Manage controller servers in your browser. Open the desktop app for local operations.",
      introduction: "Monitor your remote game servers and connected machines.",
    },
    {
      runtime: "desktop",
      desktop: true,
      heading: "Desktop + Remote View",
      summary: "Operate local servers and keep your remote fleet within reach.",
      introduction: "Monitor your game servers across this machine and your remote fleet.",
    },
  ])("describes connected $runtime operations using available capabilities", async ({ desktop, heading, summary, introduction }) => {
    runtimeState.desktop = desktop;
    environmentState.supported = desktop;
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    remoteAccessState.remoteAuthAvailable = true;
    remoteAccessState.session = {
      source: "runtime",
      accountName: "operator",
      accessToken: "",
      refreshToken: "",
    };
    listRemoteServersMock.mockResolvedValue([]);
    render(<MemoryRouter><OverviewPage /></MemoryRouter>);

    const hero = screen.getByRole("region", { name: "Operations overview banner" });
    expect(within(hero).getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(within(hero).getByText(summary)).toBeInTheDocument();
    expect(screen.getByText(introduction)).toBeInTheDocument();
    const discovery = screen.getByRole("button", { name: "Refresh discovery" });
    if (desktop) expect(discovery).toBeEnabled();
    else expect(discovery).toBeDisabled();

    const remoteSummary = screen.getByText("Remote fleet").closest("article")!;
    await waitFor(() => expect(within(remoteSummary).getByText("0")).toBeInTheDocument());
    expect(listRemoteServersMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Remote access & fleet preference"));
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
    expect(screen.queryByRole("textbox", { name: "Username" })).not.toBeInTheDocument();
  });

  it("shows a disconnected remote fleet without implying a loaded empty inventory", () => {
    render(<MemoryRouter><OverviewPage /></MemoryRouter>);

    const summary = screen.getByText("Remote fleet").closest("article")!;
    expect(within(summary).getByText("Not connected")).toBeInTheDocument();
    expect(within(summary).queryByText("0")).not.toBeInTheDocument();
    expect(listRemoteServersMock).not.toHaveBeenCalled();
  });

  it("shows an unavailable remote fleet when inventory discovery fails", async () => {
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    listRemoteServersMock.mockRejectedValue(new Error("Controller could not be reached"));
    render(<MemoryRouter><OverviewPage /></MemoryRouter>);

    const summary = screen.getByText("Remote fleet").closest("article")!;
    expect(await within(summary).findByText("Unavailable")).toBeInTheDocument();
    expect(within(summary).queryByText("0")).not.toBeInTheDocument();
  });

  it("renders discovered local environment details", () => {
    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Operations Overview")).toBeInTheDocument();
    expect(screen.getByText("Operations Posture")).toBeInTheDocument();
    expect(screen.getByText("Desktop Command View")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Local Desktop First" })).toBeInTheDocument();
    expect(screen.getByText("Desktop local mode")).toBeInTheDocument();
    expect(screen.getByText("Docker")).toBeInTheDocument();
    expect(screen.getByText("/workspace/AlphaGSM")).toBeInTheDocument();
    expect(screen.getByText("No local discovery issues reported.")).toBeInTheDocument();
  });

  it("shows the persisted remote-first fleet scope when selected", () => {
    window.localStorage.setItem("alphagsm.serverFleet.scope", "remote");

    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Remote Controller First" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remote controller" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("opens guided computer setup when the local install is missing", () => {
    Object.assign(environmentState, {
      alphagsmInstalled: false,
      configAccessible: false,
      alphagsmRoot: null,
      issues: ["AlphaGSM installation could not be discovered from the local environment."],
      servers: [],
    });
    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "Set up this computer" })).toHaveAttribute("href", "/setup");
  });

  it("returns Sign out to idle when desktop logout fails", async () => {
    remoteAccessState.remoteAuthAvailable = true;
    remoteAccessState.session = {
      source: "runtime",
      accountName: "operator",
      accessToken: "",
      refreshToken: "",
    };
    logoutMock.mockRejectedValue(new Error("keyring is locked"));
    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByText("keyring is locked")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Signing out..." })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Username" })).not.toBeInTheDocument();
  });

  it("says Sector Alpha when overview sign-in fails with a non-Error", async () => {
    remoteAccessState.remoteAuthAvailable = true;
    remoteAccessState.session = null;
    loginMock.mockRejectedValue({});
    render(
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>,
    );

    const username = await screen.findByRole("textbox", { name: "Username" });
    fireEvent.change(username, {
      target: { value: "operator" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "secret" },
    });
    fireEvent.click(username.closest("form")!.querySelector("button[type='submit']")!);

    expect(await screen.findByText("Sector Alpha sign-in failed.")).toBeInTheDocument();
  });
});

describe("OverviewPage discovery issues", () => {
  const issues = [
    "AlphaGSM was found but can't run: it didn't respond within 30 seconds. Refresh discovery to try again.",
    "Docker runtime is configured but Docker isn't available: Docker was not found. Install Docker, then refresh discovery.",
    "Some server definitions can't be read: tf2-main, valheim",
    "AlphaGSM was found only on PATH (/usr/bin/alphagsm), so the app can't locate its installation folder.",
  ];

  beforeEach(() => {
    runtimeState.desktop = true;
    remoteAccessState.enabled = false;
    Object.assign(environmentState, { supported: true, alphagsmInstalled: true, issues });
  });

  it.each(issues)("shows without expanding anything: %s", (issue) => {
    render(<MemoryRouter><OverviewPage /></MemoryRouter>);

    const shown = screen.getByText(issue);
    expect(shown.closest("details")).toBeNull();
    expect(shown.closest("[role=status]")).not.toBeNull();
    expect(shown.closest("[role=alert]")).toBeNull();
  });

  it("asks for a fresh check when the user refreshes discovery", () => {
    render(<MemoryRouter><OverviewPage /></MemoryRouter>);

    fireEvent.click(screen.getByRole("button", { name: "Refresh discovery" }));

    expect(refreshMock).toHaveBeenLastCalledWith(true);
  });

  it("keeps the hosted web view as it was", () => {
    runtimeState.desktop = false;
    Object.assign(environmentState, {
      supported: false,
      issues: ["Local AlphaGSM discovery is only available in the desktop app."],
    });
    render(<MemoryRouter><OverviewPage /></MemoryRouter>);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Local AlphaGSM discovery is only available in the desktop app.").closest("details")).not.toBeNull();
  });
});
