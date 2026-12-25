import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServersPage } from "./ServersPage";
import tf2Cover from "../../assets/game-art/teamfortress2.svg";


afterEach(cleanup);

const { optimizeBannerImageFileMock, remoteAccessState, listRemoteServersMock } = vi.hoisted(() => ({
  optimizeBannerImageFileMock: vi.fn(),
  listRemoteServersMock: vi.fn(),
  remoteAccessState: {
    controllerConfigured: false,
    remoteAuthAvailable: true,
    sessionReady: true,
    enabled: false,
  },
}));

vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("../nodes/sshNodes", () => ({ listSshNodes: async () => [], listSshNodeServers: async () => [] }));

vi.mock("./serverVisuals", async () => {
  const actual = await vi.importActual<typeof import("./serverVisuals")>("./serverVisuals");
  return {
    ...actual,
    optimizeBannerImageFile: optimizeBannerImageFileMock,
  };
});

vi.mock("../../platform/remoteApi", () => ({
  getRemoteApiClient: () => ({
    listServers: listRemoteServersMock,
  }),
}));

vi.mock("../local/useLocalEnvironment", () => ({
  useLocalEnvironment: () => ({
    status: "ready",
    environment: {
      supported: true,
      alphagsmInstalled: true,
      configAccessible: true,
      dockerAvailable: false,
      runtimeBackend: "subprocess",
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
      servers: [
        { id: "tf2-main", path: "/home/user/.alphagsm/conf/tf2-main.json", module: "teamfortress2" },
        { id: "cs2-east", path: "/home/user/.alphagsm/conf/cs2-east.json" },
        { id: "ops-sandbox", path: "/home/user/.alphagsm/conf/ops-sandbox.json" },
      ],
    },
    error: null,
    refresh: vi.fn().mockResolvedValue(undefined),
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

describe("ServersPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    optimizeBannerImageFileMock.mockReset();
    listRemoteServersMock.mockReset();
    listRemoteServersMock.mockResolvedValue([
      {
        id: "remote-eu-1",
        name: "EU Remote One",
        status: "running",
        map: "de_dust2",
        playerCount: 12,
        runtimeBackend: "docker",
        location: "eu-west",
        updatedAt: "2026-05-19T12:00:00.000Z",
      },
    ]);
    remoteAccessState.controllerConfigured = false;
    remoteAccessState.remoteAuthAvailable = true;
    remoteAccessState.sessionReady = true;
    remoteAccessState.enabled = false;
  });

  it("renders discovered local servers", () => {
    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Server Library" })).toBeInTheDocument();
    expect(screen.getByText("tf2-main")).toBeInTheDocument();
    expect(screen.getByText("cs2-east")).toBeInTheDocument();
    expect(screen.getByText("ops-sandbox")).toBeInTheDocument();
    expect(screen.getAllByText("This machine", { selector: ".library-card-machine" })).toHaveLength(3);
    expect(screen.getByRole("link", { name: "Download a game server" })).toHaveAttribute(
      "href",
      "/games",
    );
    expect(screen.getAllByRole("link", { name: /open server/i })[0]).toHaveAttribute(
      "href",
      "/servers/tf2-main?source=local",
    );
    expect(screen.getAllByLabelText("Banner style")).toHaveLength(3);
    expect(screen.queryByText("running")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Connect machine" })).toHaveAttribute("href", "/nodes#ssh-machines");
    expect(screen.getByRole("button", { name: "Refresh library" })).toBeInTheDocument();
    // Definitions without module metadata retain their repairable library card.
    expect(screen.getByText("OS")).toBeInTheDocument();
  });

  it("uses real discovered module metadata for TF2 artwork and game search", () => {
    render(<MemoryRouter><ServersPage /></MemoryRouter>);
    const card = screen.getByRole("heading", { name: "tf2-main" }).closest("article")!;
    expect(card.querySelector(".library-card-cover > img")).toHaveAttribute("src", tf2Cover);
    expect(card.querySelector(".library-card-logo")).toHaveAttribute("src", expect.stringContaining("tf2-logo"));
    expect(within(card).getByText(/Checking status…|Unavailable/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search servers" }), { target: { value: "teamfortress2" } });
    expect(screen.getByRole("heading", { name: "tf2-main" })).toBeInTheDocument();
    expect(screen.getByText("1 of 3 servers")).toBeInTheDocument();
  });


  it("filters local IDs and paths without changing inventory totals", () => {
    render(<MemoryRouter><ServersPage /></MemoryRouter>);
    const search = screen.getByRole("searchbox", { name: "Search servers" });
    fireEvent.change(search, { target: { value: "TF2" } });
    expect(screen.getByRole("heading", { name: "tf2-main" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "cs2-east" })).not.toBeInTheDocument();
    expect(screen.getByText("1 of 3 servers")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Machine" })).toHaveValue("all");
    expect(screen.getByRole("link", { name: /open server/i })).toHaveAttribute("href", "/servers/tf2-main?source=local");
    fireEvent.change(search, { target: { value: "/CONF/CS2-EAST.JSON" } });
    expect(screen.getByRole("heading", { name: "cs2-east" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "tf2-main" })).not.toBeInTheDocument();
  });

  it("clears an unmatched search and restores the fleet", () => {
    render(<MemoryRouter><ServersPage /></MemoryRouter>);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search servers" }), { target: { value: "missing-server" } });
    expect(screen.getByRole("heading", { name: "No servers match your search" })).toBeInTheDocument();
    expect(screen.getByText("0 of 3 servers")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /open server/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "No local servers found" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("searchbox", { name: "Search servers" })).toHaveValue("");
    expect(screen.getAllByRole("link", { name: /open server/i })).toHaveLength(3);
  });

  it("filters remote identifiers, names, locations and maps while preserving fleet order", async () => {
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    window.localStorage.setItem("alphagsm.serverFleet.scope", "remote");
    render(<MemoryRouter><ServersPage /></MemoryRouter>);
    await screen.findByRole("heading", { name: "EU Remote One" });
    const search = screen.getByRole("searchbox", { name: "Search servers" });
    for (const query of ["REMOTE-EU-1", "remote one", "EU-WEST", "DE_DUST2"]) {
      fireEvent.change(search, { target: { value: query } });
      expect(screen.getByRole("heading", { name: "EU Remote One" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "tf2-main" })).not.toBeInTheDocument();
      expect(screen.getByText("1 of 4 servers")).toBeInTheDocument();
    }
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getAllByRole("link", { name: /open server/i }).map((link) => link.getAttribute("href")))
      .toEqual(["/servers/remote-eu-1?source=controller", "/servers/tf2-main?source=local", "/servers/cs2-east?source=local", "/servers/ops-sandbox?source=local"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Machine" }), { target: { value: "local" } });
    expect(screen.getAllByRole("link", { name: /open server/i }).map((link) => link.getAttribute("href")))
      .toEqual(["/servers/tf2-main?source=local", "/servers/cs2-east?source=local", "/servers/ops-sandbox?source=local"]);
  });

  it("preserves scenario URLs when filtering and connecting a machine", () => {
    render(<MemoryRouter initialEntries={["/servers?scenario=authed-remote"]}><ServersPage /></MemoryRouter>);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search servers" }), { target: { value: "DE_NUKE" } });
    expect(screen.getByRole("link", { name: /open server/i })).toHaveAttribute("href", "/servers/remote-cs2-west-01?source=controller&scenario=authed-remote");
    expect(screen.getByRole("link", { name: "Connect machine" })).toHaveAttribute("href", "/nodes?scenario=authed-remote#ssh-machines");
    expect(screen.getByText("1 of 2 servers")).toBeInTheDocument();
  });

  it("keeps banner customization closed with accessible image attribution", () => {
    render(<MemoryRouter initialEntries={["/?scenario=local"]}><ServersPage /></MemoryRouter>);
    const summary = screen.getAllByText("Customize banner")[0];
    const disclosure = summary.closest("details");
    expect(disclosure).not.toHaveAttribute("open");
    expect(screen.getAllByLabelText("Banner style")[0].closest("details")).toBe(disclosure);
    expect(screen.getAllByLabelText("Custom banner")[0].closest("details")).toBe(disclosure);
    const card = summary.closest("article")!;
    fireEvent.click(summary);
    expect(within(card).getByRole("link", { name: "Original artwork" })).toHaveAttribute("href");
    expect(within(card).getByRole("link", { name: /open server/i })).toBeInTheDocument();
  });

  it("stores per-server banner style overrides locally", () => {
    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getAllByLabelText("Banner style")[0], {
      target: { value: "teal" },
    });

    expect(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")).toContain(
      '"kind":"preset"',
    );
    expect(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")).toContain(
      '"style":"teal"',
    );
  });

  it("renders stored custom banner overrides", () => {
    window.localStorage.setItem(
      "alphagsm.serverFleet.bannerOverrides",
      JSON.stringify({
        "tf2-main": {
          kind: "custom",
          imageDataUrl: "data:image/png;base64,abc123",
          fileName: "ops-banner.png",
        },
      }),
    );

    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/Custom banner override active/i)).toBeInTheDocument();
    fireEvent.click(screen.getAllByText("Customize banner")[0]);
    expect(screen.getByRole("button", { name: /use preset art/i })).toBeInTheDocument();
  });

  it("shows a success banner after saving a custom banner override", async () => {
    optimizeBannerImageFileMock.mockResolvedValue("data:image/jpeg;base64,optimized-banner");

    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getAllByLabelText("Custom banner")[0], {
      target: {
        files: [new File(["banner"], "ops-banner.png", { type: "image/png" })],
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Saved custom banner for tf2-main.")).toBeInTheDocument();
    });

    expect(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")).toContain(
      '"kind":"custom"',
    );
    expect(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")).toContain(
      '"fileName":"ops-banner.png"',
    );
  });

  it("shows an error banner when custom banner processing fails", async () => {
    optimizeBannerImageFileMock.mockRejectedValue(new Error("decode failed"));

    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getAllByLabelText("Custom banner")[0], {
      target: {
        files: [new File(["banner"], "broken-banner.png", { type: "image/png" })],
      },
    });

    await waitFor(() => {
      expect(
        screen.getByRole("alert", { name: "" }),
      ).toBeInTheDocument();
    });

    expect(
      screen.getByText("Custom banner processing failed for tf2-main."),
    ).toBeInTheDocument();
    expect(window.localStorage.getItem("alphagsm.serverFleet.bannerOverrides")).toBeNull();
  });

  it("prompts for session sign-in when remote controller access is configured but signed out", () => {
    remoteAccessState.controllerConfigured = true;

    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Sign In For Remote Fleet Access" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Session & Auth" })).toHaveAttribute(
      "href",
      "/session",
    );
  });

  it("retries the controller from its error banner", async () => {
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    listRemoteServersMock.mockRejectedValueOnce(new Error("The controller returned an unexpected response"));
    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("The controller returned an unexpected response")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Retry controller" }));

    await waitFor(() => expect(screen.getByText("EU Remote One")).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry controller" })).not.toBeInTheDocument());
  });

  it("supports switching to a remote-first fleet view while keeping local servers selectable", async () => {
    remoteAccessState.controllerConfigured = true;
    remoteAccessState.enabled = true;
    window.localStorage.setItem("alphagsm.serverFleet.scope", "remote");

    render(
      <MemoryRouter>
        <ServersPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("EU Remote One")).toBeInTheDocument();
    });

    expect(screen.getByRole("combobox", { name: "Machine" })).toHaveValue("all");
    expect(screen.getByRole("option", { name: "Remote controller" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "This machine" })).toBeInTheDocument();

    const openLinks = screen.getAllByRole("link", { name: /open server/i }).map((link) =>
      link.getAttribute("href"),
    );

    expect(openLinks).toContain("/servers/remote-eu-1?source=controller");
    expect(openLinks).toContain("/servers/tf2-main?source=local");
  });
});
