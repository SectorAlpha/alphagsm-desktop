import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);
import { NodesPage } from "./NodesPage";

const scenarioState = vi.hoisted(() => ({
  current: null as { name: string; remoteNodes: typeof mockNodes } | null,
}));

const remoteAccessState = vi.hoisted(() => ({
  controllerConfigured: false,
  remoteAuthAvailable: true,
  sessionReady: true,
  enabled: false,
}));

const mockNodes = [
  {
    id: "node-west-01",
    name: "West Coast Primary",
    region: "us-west-2",
    status: "online" as const,
    runtimeBackend: "docker" as const,
    serverCount: 2,
    capacity: 8,
    apiEndpoint: "https://nodes.sector-alpha.net/west-01",
    updatedAt: "2026-05-04T09:00:00.000Z",
  },
  {
    id: "node-east-02",
    name: "East Coast Staging",
    region: "us-east-1",
    status: "degraded" as const,
    runtimeBackend: "docker" as const,
    serverCount: 1,
    capacity: 4,
    apiEndpoint: "https://nodes.sector-alpha.net/east-02",
    updatedAt: "2026-05-04T08:55:00.000Z",
  },
];

// Default: scenario override provides nodes directly.
vi.mock("../demo/scenarios", () => ({
  useScreenshotScenario: () => scenarioState.current,
}));

// Remote API client stub used when no scenario override is present.
vi.mock("../../platform/remoteApi", () => ({
  getRemoteApiBaseUrl: () => (remoteAccessState.controllerConfigured ? "https://controller.example" : ""),
  getRemoteApiClient: () => ({
    listNodes: () => Promise.resolve(mockNodes),
    listServers: () => Promise.resolve([]),
  }),
}));

vi.mock("../../platform/useRemoteAccessState", () => ({
  useRemoteAccessState: () => ({
    controllerConfigured: remoteAccessState.controllerConfigured,
    remoteAuthAvailable: remoteAccessState.remoteAuthAvailable,
    sessionReady: remoteAccessState.sessionReady,
    session: remoteAccessState.enabled
      ? { accessToken: "access-token", refreshToken: "refresh-token", source: "runtime" as const }
      : null,
    enabled: remoteAccessState.enabled,
  }),
}));

const tauriState = vi.hoisted(() => ({
  enabled: false,
}));

const listSshNodesMock = vi.hoisted(() =>
  vi.fn((..._args: unknown[]): unknown => Promise.resolve([] as Array<Record<string, unknown>>)),
);
const saveSshNodeMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const deleteSshNodeMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const trustSshHostKeyMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const readSshHostKeyMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const listSshNodeServersMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));

vi.mock("../../platform/runtime", () => ({
  isTauriRuntime: () => tauriState.enabled,
}));

vi.mock("./sshNodes", () => ({
  listSshNodes: (...args: unknown[]) => listSshNodesMock(...args),
  saveSshNode: (...args: unknown[]) => saveSshNodeMock(...args),
  deleteSshNode: (...args: unknown[]) => deleteSshNodeMock(...args),
  trustSshHostKey: (...args: unknown[]) => trustSshHostKeyMock(...args),
  readSshHostKey: (...args: unknown[]) => readSshHostKeyMock(...args),
  listSshNodeServers: (...args: unknown[]) => listSshNodeServersMock(...args),
}));

function renderPage() {
  tauriState.enabled = true;
  return render(
    <MemoryRouter>
      <NodesPage />
    </MemoryRouter>,
  );
}

describe("NodesPage", () => {
  beforeEach(() => {
    scenarioState.current = {
      name: "authed-remote",
      remoteNodes: mockNodes,
    };
    tauriState.enabled = false;
    listSshNodesMock.mockReset();
    listSshNodesMock.mockResolvedValue([]);
    saveSshNodeMock.mockReset();
    deleteSshNodeMock.mockReset();
    trustSshHostKeyMock.mockReset();
    readSshHostKeyMock.mockReset();
    listSshNodeServersMock.mockReset();
  });

  afterEach(() => {
    scenarioState.current = null;
    remoteAccessState.controllerConfigured = false;
    remoteAccessState.remoteAuthAvailable = true;
    remoteAccessState.sessionReady = true;
    remoteAccessState.enabled = false;
    tauriState.enabled = false;
  });

  it("renders the nodes page with fleet header", () => {
    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Remote Nodes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Node Fleet" })).toBeInTheDocument();
    expect(screen.getByText("Infrastructure")).toBeInTheDocument();
  });

  it("places Your machines before the controller fleet content", () => {
    renderPage();
    const machines = screen.getByRole("heading", { name: "Your machines" }).closest("section");
    const controller = screen.getByRole("heading", { name: "Node Fleet" }).closest("section");
    expect(machines).toHaveAttribute("id", "ssh-machines");
    expect(machines!.compareDocumentPosition(controller!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText("Controller nodes")).toBeInTheDocument();
  });

  it("does not report zero fleet health when no controller is configured", () => {
    scenarioState.current = null;
    renderPage();
    expect(screen.getByText(/Controller is not configured/)).toBeInTheDocument();
    expect(screen.queryByText("Nodes reporting healthy")).not.toBeInTheDocument();
    expect(screen.queryByText("0 / 0")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Your machines" })).toBeInTheDocument();
  });

  it("shows stat cards for node health counts", () => {
    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    // Use 'detail' text from StatCards — these are unique in the DOM
    expect(screen.getByText("Nodes reporting healthy")).toBeInTheDocument();
    expect(screen.getByText("Nodes with reduced capacity")).toBeInTheDocument();
    expect(screen.getByText("Unreachable nodes")).toBeInTheDocument();
    expect(screen.getByText("Hosted across all nodes")).toBeInTheDocument();
  });

  it("renders node detail cards from scenario data", () => {
    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("West Coast Primary")).toBeInTheDocument();
    expect(screen.getByText("East Coast Staging")).toBeInTheDocument();
    expect(screen.getByText("us-west-2")).toBeInTheDocument();
    expect(screen.getByText("us-east-1")).toBeInTheDocument();
  });

  it("exposes each node capacity bar and its current value to assistive technology", () => {
    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    // NodeCapacityBar renders a meter role labelled with the capacity details
    const meters = screen.getAllByRole("meter");
    expect(meters.length).toBe(2);
    expect(meters[0]).toHaveAttribute("aria-label", "Capacity: 2 of 8 servers");
    expect(meters[0]).toHaveAttribute("aria-valuemin", "0");
    expect(meters[0]).toHaveAttribute("aria-valuemax", "100");
    expect(meters[0]).toHaveAttribute("aria-valuenow", "25");
    expect(meters[0]).toHaveAttribute("aria-valuetext", "2 of 8 servers");
    expect(meters[1]).toHaveAttribute("aria-label", "Capacity: 1 of 4 servers");
    expect(meters[1]).toHaveAttribute("aria-valuenow", "25");
    expect(meters[1]).toHaveAttribute("aria-valuetext", "1 of 4 servers");
  });

  it("shows combined capacity in the Servers stat card", () => {
    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    // 2+1 = 3 total servers, 8+4 = 12 total capacity
    expect(screen.getByText("3 / 12")).toBeInTheDocument();
  });

  it("loads nodes from the remote API when no scenario override is present", async () => {
    scenarioState.current = null;
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;

    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    // After the async API call resolves, node cards should appear.
    await waitFor(() => {
      expect(screen.getByText("West Coast Primary")).toBeInTheDocument();
    });
  });

  it("prompts for session sign-in when the controller is configured but no session is active", async () => {
    scenarioState.current = null;
    remoteAccessState.controllerConfigured = true;

    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Sign In For Remote Node Access" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Session & Auth" })).toHaveAttribute(
      "href",
      "/session",
    );
  });

  it("saves an SSH node and lists its servers", async () => {
    scenarioState.current = null;
    saveSshNodeMock.mockResolvedValue({
      id: "games-1",
      name: "Games",
      user: "operator",
      host: "games.example",
      port: 22,
      identityFile: null,
      jump: null,
      remoteBin: "alphagsm",
      remoteDataPath: ".alphagsm/conf",
      remoteApiPort: null,
    });
    listSshNodeServersMock.mockResolvedValue([{ nodeId: "games-1", serverId: "cs2" }]);

    renderPage();
    await userEvent.type(screen.getByLabelText("SSH host"), "games.example");
    await userEvent.type(screen.getByLabelText("SSH user"), "operator");
    await userEvent.click(screen.getByRole("button", { name: "Add SSH node" }));

    expect(await screen.findByRole("link", { name: "cs2" })).toHaveAttribute(
      "href",
      "/nodes/ssh/games-1/servers/cs2",
    );
  });

  it("hides SSH node setup outside the desktop app", () => {
    scenarioState.current = null;
    render(
      <MemoryRouter>
        <NodesPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Your machines" })).toBeInTheDocument();
    expect(screen.getByText("SSH nodes are available in the desktop app.")).toBeInTheDocument();
    expect(screen.queryByLabelText("SSH host")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add SSH node" })).not.toBeInTheDocument();
    expect(listSshNodesMock).not.toHaveBeenCalled();
  });

  it("sends host as the name when the SSH name is blank", async () => {
    scenarioState.current = null;
    saveSshNodeMock.mockResolvedValue({
      id: "games-1",
      name: "games.example",
      user: "operator",
      host: "games.example",
      port: 22,
      identityFile: null,
      jump: null,
      remoteBin: "alphagsm",
      remoteDataPath: ".alphagsm/conf",
      remoteApiPort: null,
    });
    listSshNodeServersMock.mockResolvedValue([]);

    renderPage();
    await userEvent.type(screen.getByLabelText("SSH host"), "games.example");
    await userEvent.type(screen.getByLabelText("SSH user"), "operator");
    await userEvent.click(screen.getByRole("button", { name: "Add SSH node" }));

    await waitFor(() => {
      expect(saveSshNodeMock).toHaveBeenCalled();
    });
    const input = saveSshNodeMock.mock.calls[0][0] as {
      id: string;
      name: string;
      user: string;
      host: string;
      port: number | null;
      identityFile: string | null;
      jump: string | null;
      remoteBin: string | null;
      remoteDataPath: string | null;
      remoteApiPort: number | null;
    };
    expect(input).toMatchObject({
      name: "games.example",
      user: "operator",
      host: "games.example",
      port: 22,
      identityFile: null,
      jump: null,
      remoteBin: "alphagsm",
      remoteDataPath: ".alphagsm/conf",
      remoteApiPort: null,
    });
    expect(input.id).toMatch(/^[a-z0-9][a-z0-9-]{0,40}$/);
    expect(input.id).not.toBe("games-1");
  });

  it("trusts an untrusted host key and then lists servers", async () => {
    scenarioState.current = null;
    const keyLine = "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake";
    listSshNodesMock.mockResolvedValue([
      {
        id: "games-1",
        name: "Games",
        user: "operator",
        host: "games.example",
        port: 22,
        identityFile: null,
        jump: null,
        remoteBin: "alphagsm",
        remoteDataPath: ".alphagsm/conf",
        remoteApiPort: null,
      },
    ]);
    listSshNodeServersMock
      .mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockResolvedValueOnce([{ nodeId: "games-1", serverId: "cs2" }]);
    readSshHostKeyMock.mockResolvedValue({ line: keyLine, fingerprint: "SHA256:example-offered-fingerprint" });
    trustSshHostKeyMock.mockResolvedValue(undefined);

    renderPage();

    expect(await screen.findByText(keyLine)).toBeInTheDocument();
    expect(screen.getByText("Offered fingerprint")).toBeInTheDocument();
    expect(screen.getByText("SHA256:example-offered-fingerprint")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Trust this host key" }));

    expect(trustSshHostKeyMock).toHaveBeenCalledWith("games-1", keyLine);
    expect(await screen.findByRole("link", { name: "cs2" })).toHaveAttribute(
      "href",
      "/nodes/ssh/games-1/servers/cs2",
    );
  });

  it("shows an already-trusted host key error without a replace button", async () => {
    scenarioState.current = null;
    const keyLine = "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake";
    listSshNodesMock.mockResolvedValue([
      {
        id: "games-1",
        name: "Games",
        user: "operator",
        host: "games.example",
        port: 22,
        identityFile: null,
        jump: null,
        remoteBin: "alphagsm",
        remoteDataPath: ".alphagsm/conf",
        remoteApiPort: null,
      },
    ]);
    listSshNodeServersMock.mockRejectedValue(
      new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."),
    );
    readSshHostKeyMock.mockResolvedValue({ line: keyLine, fingerprint: "SHA256:example-offered-fingerprint" });
    trustSshHostKeyMock.mockRejectedValue(
      new Error("Host key for games.example is already trusted. Refusing to replace it."),
    );

    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Trust this host key" }));

    expect(
      await screen.findByText("Host key for games.example is already trusted. Refusing to replace it."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();
  });
});
