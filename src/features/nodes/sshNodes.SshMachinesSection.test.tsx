import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SshNode, SshNodeServer } from "../../domain/models";
import { SshMachinesSection } from "./SshMachinesSection";

afterEach(cleanup);

import { SshNodeError } from "./sshFailure";
const tauriState = vi.hoisted(() => ({
  enabled: true,
}));

const listSshNodesMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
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

function sshNode(overrides: Partial<SshNode> = {}): SshNode {
  return {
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
    ...overrides,
  };
}

function renderSection() {
  return render(
    <MemoryRouter>
      <SshMachinesSection />
    </MemoryRouter>,
  );
}

describe("SshMachinesSection", () => {
  beforeEach(() => {
    tauriState.enabled = true;
    listSshNodesMock.mockReset();
    listSshNodesMock.mockResolvedValue([]);
    saveSshNodeMock.mockReset();
    deleteSshNodeMock.mockReset();
    trustSshHostKeyMock.mockReset();
    readSshHostKeyMock.mockReset();
    listSshNodeServersMock.mockReset();
    listSshNodeServersMock.mockResolvedValue([]);
  });

  it("links each saved machine to its preselected server creation flow", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]); renderSection();
    expect(await screen.findByRole("link", { name: "Create server on this machine" })).toHaveAttribute("href", "/servers/create?target=ssh&nodeId=games-1");
  });

  it("preserves the linked machines section and heading in a preview", () => {
    render(<MemoryRouter initialEntries={["/nodes?scenario=local"]}><SshMachinesSection /></MemoryRouter>);
    const section = screen.getByRole("heading", { name: "Your machines" }).closest("section");
    expect(section).toHaveAttribute("id", "ssh-machines");
    expect(section).toHaveClass("ssh-machines-section");
    expect(listSshNodesMock).not.toHaveBeenCalled();
    expect(saveSshNodeMock).not.toHaveBeenCalled();
  });

  it("keeps scenario machine links navigable without reading native profiles", async () => {
    render(<MemoryRouter initialEntries={["/nodes?scenario=ssh-fleet"]}><SshMachinesSection /></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "West SSH Machine" })).toBeInTheDocument();
    const card = screen.getByRole("heading", { name: "West SSH Machine" }).closest("article")!;
    expect(within(card).getByRole("link", { name: "Create server on this machine" })).toHaveAttribute("href", "/servers/create?target=ssh&nodeId=ssh-west&scenario=ssh-fleet");
    expect(listSshNodesMock).not.toHaveBeenCalled(); expect(listSshNodeServersMock).not.toHaveBeenCalled();
  });

  it("keeps the server refresh when a second Trust click starts while the first is in flight", async () => {
    const keyLine = "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake";
    let resolveTrust: (() => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock
      .mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockResolvedValue([{ nodeId: "games-1", serverId: "cs2" }]);
    readSshHostKeyMock.mockResolvedValue(keyLine);
    trustSshHostKeyMock.mockImplementation(() => {
      if (trustSshHostKeyMock.mock.calls.length === 1) {
        screen.getByRole("button", { name: "Trust this host key" }).dispatchEvent(
          new MouseEvent("click", { bubbles: true }),
        );
        return new Promise<void>((resolve) => {
          resolveTrust = resolve;
        });
      }
      return Promise.reject(
        new Error("Host key for games.example is already trusted. Refusing to replace it."),
      );
    });

    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Trust this host key" }));

    expect(trustSshHostKeyMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Trust this host key" })).toBeDisabled();
    resolveTrust?.();

    expect(await screen.findByRole("link", { name: "cs2" })).toBeInTheDocument();
    expect(
      screen.queryByText("Host key for games.example is already trusted. Refusing to replace it."),
    ).not.toBeInTheDocument();
  });

  it("offers Trust from the failure kind, not from the sentence", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(
      new SshNodeError("Reworded: unknown host key.", "host-key-unknown", { host: "games.example" }),
    );
    readSshHostKeyMock.mockResolvedValue("games.example ssh-ed25519 AAA");

    renderSection();

    expect(await screen.findByRole("button", { name: "Trust this host key" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Reworded: unknown host key.");
  });

  it.each(["host-key-changed", "jump-host-key-changed", "jump-host-key"] as const)(
    "never offers Trust for a %s failure",
    async (kind) => {
      listSshNodesMock.mockResolvedValue([sshNode()]);
      // Even with the unknown-key sentence, the kind decides.
      listSshNodeServersMock.mockRejectedValueOnce(
        new SshNodeError(
          "games.example's host key isn't trusted yet. Review its fingerprint to trust it.",
          kind,
          {},
        ),
      );

      renderSection();

      expect(await screen.findByRole("alert")).toBeInTheDocument();
      expect(readSshHostKeyMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();
    },
  );

  it("does not drop another machine's server list when one host key is trusted", async () => {
    const alpha = sshNode({ id: "alpha", name: "Alpha", host: "alpha.example" });
    const beta = sshNode({ id: "beta", name: "Beta", host: "beta.example" });
    let resolveAlpha: ((servers: SshNodeServer[]) => void) | undefined;
    listSshNodesMock.mockResolvedValue([alpha, beta]);
    listSshNodeServersMock.mockImplementation((nodeId: unknown) => {
      if (nodeId === "alpha") {
        return new Promise<SshNodeServer[]>((resolve) => {
          resolveAlpha = resolve;
        });
      }
      if (listSshNodeServersMock.mock.calls.filter((call) => call[0] === "beta").length === 1) {
        return Promise.reject(new Error("beta.example's host key isn't trusted yet. Review its fingerprint to trust it."));
      }
      return Promise.resolve([{ nodeId: "beta", serverId: "cs2" }]);
    });
    readSshHostKeyMock.mockResolvedValue("beta.example ssh-ed25519 AAA");
    trustSshHostKeyMock.mockResolvedValue(undefined);

    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Trust this host key" }));
    expect(await screen.findByRole("link", { name: "cs2" })).toBeInTheDocument();

    resolveAlpha?.([{ nodeId: "alpha", serverId: "tf2" }]);

    expect(await screen.findByRole("link", { name: "tf2" })).toBeInTheDocument();
  });

  it("still shows a saved node and clears the form when Remove runs during Add", async () => {
    let resolveSave: ((node: SshNode) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode({ id: "alpha", name: "Alpha", host: "alpha.example" })]);
    deleteSshNodeMock.mockResolvedValue(undefined);
    saveSshNodeMock.mockImplementation(() => {
      if (saveSshNodeMock.mock.calls.length === 1) {
        screen
          .getByRole("button", { name: "Add SSH node" })
          .closest("form")
          ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        return new Promise<SshNode>((resolve) => {
          resolveSave = resolve;
        });
      }
      return Promise.reject(new Error("second save"));
    });

    renderSection();
    await screen.findByRole("button", { name: "Remove Alpha" });
    await userEvent.type(screen.getByLabelText("SSH host"), "new.example");
    await userEvent.type(screen.getByLabelText("SSH user"), "ops");
    await userEvent.click(screen.getByRole("button", { name: "Add SSH node" }));

    expect(saveSshNodeMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Adding SSH node..." })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Remove Alpha" }));
    resolveSave?.(
      sshNode({
        id: "new-1",
        name: "new.example",
        user: "ops",
        host: "new.example",
      }),
    );

    expect(await screen.findByRole("heading", { name: "new.example" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Alpha" })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Add SSH node" })).toBeEnabled();
    });
    expect(screen.queryByText("second save")).not.toBeInTheDocument();
  });

  it("says it is checking while the server list is in flight", async () => {
    let resolveList: (servers: SshNodeServer[]) => void = () => {};
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockImplementation(
      () =>
        new Promise<SshNodeServer[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    renderSection();

    expect(await screen.findByText("Checking this machine for servers.")).toBeInTheDocument();
    expect(screen.queryByText("No servers reported for this machine yet.")).not.toBeInTheDocument();

    resolveList([]);

    expect(await screen.findByText("No servers reported for this machine yet.")).toBeInTheDocument();
    expect(screen.queryByText("Checking this machine for servers.")).not.toBeInTheDocument();
  });

  it("hides the empty server sentence while the host key is untrusted", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValue(
      new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."),
    );
    readSshHostKeyMock.mockResolvedValue(
      "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake",
    );

    renderSection();

    expect(await screen.findByRole("button", { name: "Trust this host key" })).toBeInTheDocument();
    expect(screen.queryByText("No servers reported for this machine yet.")).not.toBeInTheDocument();
    expect(screen.queryByText("Checking this machine for servers.")).not.toBeInTheDocument();
  });

  it("tells the operator the identity file must be an absolute path", async () => {
    renderSection();
    await userEvent.click(screen.getByText("Advanced connection settings"));

    expect(
      await screen.findByText(
        "The identity file must be an absolute path, such as /home/me/.ssh/id_ed25519.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps only name, user and host in the basic connection form", () => {
    renderSection();
    const advanced = screen.getByText("Advanced connection settings").closest("details");
    expect(advanced).not.toHaveAttribute("open");
    for (const label of ["SSH port", "SSH identity file", "SSH jump", "Remote binary", "Remote data path", "Remote API port"]) {
      expect(advanced).toContainElement(screen.getByLabelText(label, { exact: false }));
    }
    expect(advanced).not.toContainElement(screen.getByLabelText("SSH host"));
    expect(screen.getByText(/SSH config is ignored/)).toHaveTextContent(/host address.*key.*jump/i);
  });

  it("retries a failed machine connection and shows the recovered servers", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new Error("Could not resolve hostname games.example"))
      .mockResolvedValueOnce([{ nodeId: "games-1", serverId: "cs2" }]);
    renderSection();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not resolve hostname");
    await userEvent.click(screen.getByRole("button", { name: "Retry connection" }));
    expect(await screen.findByRole("link", { name: "cs2" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh servers" })).toBeEnabled();
  });

  it("edits the existing node ID and binary, then discards the old pending list", async () => {
    let resolveOld: ((servers: SshNodeServer[]) => void) | undefined;
    let resolveNew: ((servers: SshNodeServer[]) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockImplementationOnce(() => new Promise<SshNodeServer[]>((resolve) => { resolveOld = resolve; }))
      .mockImplementationOnce(() => new Promise<SshNodeServer[]>((resolve) => { resolveNew = resolve; }));
    const edited = sshNode({ host: "192.0.2.4", remoteBin: "/home/ubuntu/alphagsm-sector-alpha/alphagsm" });
    saveSshNodeMock.mockResolvedValue(edited);
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Edit connection" }));
    expect(screen.getByLabelText("SSH host")).toHaveValue("games.example");
    await userEvent.clear(screen.getByLabelText("SSH host"));
    await userEvent.type(screen.getByLabelText("SSH host"), edited.host);
    await userEvent.click(screen.getByText("Advanced connection settings"));
    await userEvent.clear(screen.getByLabelText("Remote binary"));
    await userEvent.type(screen.getByLabelText("Remote binary"), edited.remoteBin);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(listSshNodeServersMock).toHaveBeenCalledTimes(2));
    expect(saveSshNodeMock).toHaveBeenCalledWith(expect.objectContaining({ id: "games-1", host: edited.host, remoteBin: edited.remoteBin }));
    await act(async () => resolveOld?.([{ nodeId: "games-1", serverId: "obsolete" }]));
    expect(screen.queryByRole("link", { name: "obsolete" })).not.toBeInTheDocument();
    expect(screen.getByText("Checking this machine for servers.")).toBeInTheDocument();
    await act(async () => resolveNew?.([{ nodeId: "games-1", serverId: "l4d2" }]));
    expect(await screen.findByRole("link", { name: "l4d2" })).toBeInTheDocument();
    const card = screen.getByRole("heading", { name: "Games" }).closest("article")!;
    expect(within(card).getByText(edited.remoteBin)).toBeInTheDocument();
    expect(within(card).getByText(edited.remoteDataPath)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Edit connection" })).toHaveLength(1);
  });

  it("ignores a host key read from before the connection was edited", async () => {
    let resolveKey: ((key: string) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockResolvedValueOnce([]);
    readSshHostKeyMock.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveKey = resolve; }));
    saveSshNodeMock.mockResolvedValue(sshNode({ host: "192.0.2.4" }));
    renderSection();
    await waitFor(() => expect(readSshHostKeyMock).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Edit connection" }));
    await userEvent.clear(screen.getByLabelText("SSH host"));
    await userEvent.type(screen.getByLabelText("SSH host"), "192.0.2.4");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("No servers reported for this machine yet.");
    await act(async () => resolveKey?.("games.example ssh-ed25519 OLD"));
    expect(screen.queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();
    expect(screen.queryByText(/OLD/)).not.toBeInTheDocument();
    expect(trustSshHostKeyMock).not.toHaveBeenCalled();
  });

  it("clears the offered host key while refreshing an edited connection", async () => {
    let resolveRefresh: ((servers: SshNodeServer[]) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockImplementationOnce(() => new Promise<SshNodeServer[]>((resolve) => { resolveRefresh = resolve; }));
    readSshHostKeyMock.mockResolvedValue("games.example ssh-ed25519 OLD");
    saveSshNodeMock.mockResolvedValue(sshNode({ host: "192.0.2.4" }));
    renderSection();
    await screen.findByRole("button", { name: "Trust this host key" });
    await userEvent.click(screen.getByRole("button", { name: "Edit connection" }));
    await userEvent.clear(screen.getByLabelText("SSH host"));
    await userEvent.type(screen.getByLabelText("SSH host"), "192.0.2.4");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Checking this machine for servers.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();
    expect(screen.queryByText(/OLD/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => resolveRefresh?.([]));
    expect(await screen.findByText("No servers reported for this machine yet.")).toBeInTheDocument();
    expect(trustSshHostKeyMock).not.toHaveBeenCalled();
  });

  it("cancels editing without saving the connection", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Edit connection" }));
    await userEvent.clear(screen.getByLabelText("SSH host"));
    await userEvent.type(screen.getByLabelText("SSH host"), "changed.example");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("SSH host")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Add SSH node" })).toBeInTheDocument();
    expect(saveSshNodeMock).not.toHaveBeenCalled();
  });

  it("prevents removing the same node while its edited connection is saving", async () => {
    let resolveSave: ((node: SshNode) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    deleteSshNodeMock.mockResolvedValue(undefined);
    saveSshNodeMock.mockImplementationOnce(() => {
      fireEvent.click(screen.getByRole("button", { name: "Remove Games" }));
      return new Promise<SshNode>((resolve) => { resolveSave = resolve; });
    });
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Edit connection" }));
    await userEvent.clear(screen.getByLabelText("SSH host"));
    await userEvent.type(screen.getByLabelText("SSH host"), "192.0.2.4");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(deleteSshNodeMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Remove Games" })).toBeDisabled();
    await act(async () => resolveSave?.(sshNode({ host: "192.0.2.4" })));
    expect(await screen.findByRole("heading", { name: "Games" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove Games" })).toBeEnabled());
    expect(screen.getByText("operator@192.0.2.4:22")).toBeInTheDocument();
  });

  it("prevents saving an edited connection while the same node is being removed", async () => {
    let resolveDelete: (() => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Edit connection" }));
    const editForm = screen.getByRole("button", { name: "Save changes" }).closest("form")!;
    deleteSshNodeMock.mockImplementationOnce(() => {
      fireEvent.submit(editForm);
      return new Promise<void>((resolve) => { resolveDelete = resolve; });
    });
    await userEvent.click(screen.getByRole("button", { name: "Remove Games" }));
    expect(saveSshNodeMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Remove Games" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    await act(async () => resolveDelete?.());
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Games" })).not.toBeInTheDocument());
    expect(saveSshNodeMock).not.toHaveBeenCalled();
  });

  it.each(["success", "failure"] as const)("waits for host trust %s before saving an edited target", async (outcome) => {
    let resolveTrust: (() => void) | undefined;
    let rejectTrust: ((error: Error) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockResolvedValue([]);
    readSshHostKeyMock.mockResolvedValue("games.example ssh-ed25519 OLD");
    trustSshHostKeyMock.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      resolveTrust = resolve;
      rejectTrust = reject;
    }));
    saveSshNodeMock.mockResolvedValue(sshNode({ host: "192.0.2.4" }));
    renderSection();
    await screen.findByRole("button", { name: "Trust this host key" });
    await userEvent.click(screen.getByRole("button", { name: "Edit connection" }));
    await userEvent.clear(screen.getByLabelText("SSH host"));
    await userEvent.type(screen.getByLabelText("SSH host"), "192.0.2.4");
    await userEvent.click(screen.getByRole("button", { name: "Trust this host key" }));
    const saveButton = screen.getByRole("button", { name: "Save changes" });
    expect(saveButton).toBeDisabled();
    fireEvent.submit(saveButton.closest("form")!);
    expect(saveSshNodeMock).not.toHaveBeenCalled();
    await act(async () => {
      if (outcome === "success") resolveTrust?.();
      else rejectTrust?.(new Error("Host key for games.example is already trusted. Refusing to replace it."));
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled());
    listSshNodeServersMock.mockResolvedValue([{ nodeId: "games-1", serverId: "new-server" }]);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("link", { name: "new-server" })).toBeInTheDocument();
    expect(screen.getByText("operator@192.0.2.4:22")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();
  });

  it("does not refresh a removed node after its pending host trust succeeds", async () => {
    let resolveTrust: (() => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockResolvedValue([]);
    readSshHostKeyMock.mockResolvedValue("games.example ssh-ed25519 OLD");
    trustSshHostKeyMock.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveTrust = resolve; }));
    deleteSshNodeMock.mockResolvedValue(undefined);
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Trust this host key" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove Games" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Games" })).not.toBeInTheDocument());
    await act(async () => resolveTrust?.());
    expect(listSshNodeServersMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("heading", { name: "Games" })).not.toBeInTheDocument();
  });
});
