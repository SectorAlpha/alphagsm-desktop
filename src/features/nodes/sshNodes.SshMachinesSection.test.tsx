import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SshNode, SshNodeServer } from "../../domain/models";
import { SshMachinesSection } from "./SshMachinesSection";

afterEach(cleanup);

import { SshNodeError, type SshFailureKind } from "./sshFailure";
const tauriState = vi.hoisted(() => ({
  enabled: true,
}));

const listSshNodesMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const saveSshNodeMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const deleteSshNodeMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const trustSshHostKeyMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const readSshHostKeyMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const listSshNodeServersMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const readSshHostKeyChangeMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const replaceSshHostKeyMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));
const testSshNodeMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown => undefined));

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
  readSshHostKeyChange: (...args: unknown[]) => readSshHostKeyChangeMock(...args),
  replaceSshHostKey: (...args: unknown[]) => replaceSshHostKeyMock(...args),
  testSshNode: (...args: unknown[]) => testSshNodeMock(...args),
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

function sshHealth(overrides: Record<string, unknown> = {}) {
  return {
    reachable: { ok: true, failure: null },
    alphagsm: { ok: true, detail: "AlphaGSM 1.4.0 found at /usr/bin/alphagsm", value: null },
    python: { ok: true, detail: "python3 3.12.3 found", value: null },
    timeoutCmd: { ok: true, detail: "GNU timeout is available", value: null },
    dataPath: { ok: true, detail: "Data folder /home/operator/.alphagsm/conf is writable", value: null },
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
    readSshHostKeyChangeMock.mockReset();
    readSshHostKeyChangeMock.mockResolvedValue({
      oldKeyType: "ssh-rsa",
      oldFingerprint: "SHA256:oldold",
      newKeyType: "ssh-ed25519",
      newFingerprint: "SHA256:newnew",
    });
    replaceSshHostKeyMock.mockReset();
    testSshNodeMock.mockReset();
    testSshNodeMock.mockResolvedValue(sshHealth());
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
    readSshHostKeyMock.mockResolvedValue({ line: keyLine, fingerprint: "SHA256:example-offered-fingerprint" });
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
    readSshHostKeyMock.mockResolvedValue({ line: "games.example ssh-ed25519 AAA", fingerprint: "SHA256:example-offered-fingerprint" });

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
    readSshHostKeyMock.mockResolvedValue({ line: "beta.example ssh-ed25519 AAA", fingerprint: "SHA256:example-offered-fingerprint" });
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
    readSshHostKeyMock.mockResolvedValue({ line: "games.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFake", fingerprint: "SHA256:example-offered-fingerprint" });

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
    let resolveKey: ((key: { line: string; fingerprint: string }) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockResolvedValueOnce([]);
    readSshHostKeyMock.mockImplementationOnce(() => new Promise<{ line: string; fingerprint: string }>((resolve) => { resolveKey = resolve; }));
    saveSshNodeMock.mockResolvedValue(sshNode({ host: "192.0.2.4" }));
    renderSection();
    await waitFor(() => expect(readSshHostKeyMock).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: "Edit connection" }));
    await userEvent.clear(screen.getByLabelText("SSH host"));
    await userEvent.type(screen.getByLabelText("SSH host"), "192.0.2.4");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await screen.findByText("No servers reported for this machine yet.");
    await act(async () => resolveKey?.({ line: "games.example ssh-ed25519 OLD", fingerprint: "SHA256:example-offered-fingerprint" }));
    expect(screen.queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();
    expect(screen.queryByText(/OLD/)).not.toBeInTheDocument();
    expect(trustSshHostKeyMock).not.toHaveBeenCalled();
  });

  it("clears the offered host key while refreshing an edited connection", async () => {
    let resolveRefresh: ((servers: SshNodeServer[]) => void) | undefined;
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new Error("games.example's host key isn't trusted yet. Review its fingerprint to trust it."))
      .mockImplementationOnce(() => new Promise<SshNodeServer[]>((resolve) => { resolveRefresh = resolve; }));
    readSshHostKeyMock.mockResolvedValue({ line: "games.example ssh-ed25519 OLD", fingerprint: "SHA256:example-offered-fingerprint" });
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
    readSshHostKeyMock.mockResolvedValue({ line: "games.example ssh-ed25519 OLD", fingerprint: "SHA256:example-offered-fingerprint" });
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
    readSshHostKeyMock.mockResolvedValue({ line: "games.example ssh-ed25519 OLD", fingerprint: "SHA256:example-offered-fingerprint" });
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

  async function failWith(kind: SshFailureKind, message = `failure: ${kind}`) {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockRejectedValueOnce(new SshNodeError(message, kind, {}));
    renderSection();
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    return screen.getByRole("heading", { name: "Games" }).closest("article")!;
  }

  it.each([
    ["auth-rejected", /check the key or user/i],
    ["dns-failed", /check the address/i],
    ["remote-command-missing", /path of the remote binary/i],
    ["remote-path-missing", /correct the remote data path/i],
    ["jump-host-key", /trust the jump machine/i],
    ["jump-host-key-changed", /jump machine/i],
  ] as const)("points a %s failure at Edit connection", async (kind, hint) => {
    const card = await failWith(kind);
    expect(within(card).getByText(hint)).toHaveTextContent("Edit connection");
    expect(within(card).getByRole("button", { name: "Edit connection" })).not.toHaveClass("action-button-secondary");
    expect(within(card).queryByRole("button", { name: "Retry connection" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /replace trusted key/i })).not.toBeInTheDocument();
    expect(readSshHostKeyChangeMock).not.toHaveBeenCalled();
    expect(readSshHostKeyMock).not.toHaveBeenCalled();
  });

  it.each(["timed-out", "unreachable", "refused", "connection-lost"] as const)(
    "offers Retry after a %s failure",
    async (kind) => {
      const card = await failWith(kind);
      const retry = within(card).getByRole("button", { name: "Retry connection" });
      expect(retry).not.toHaveClass("action-button-secondary");
      expect(within(card).getByRole("button", { name: "Edit connection" })).toHaveClass("action-button-secondary");
      await userEvent.click(retry);
      expect(await within(card).findByText("No servers reported for this machine yet.")).toBeInTheDocument();
      expect(listSshNodeServersMock).toHaveBeenCalledTimes(2);
    },
  );

  it("offers a status check, not Retry, while a command may still be running", async () => {
    const card = await failWith("still-running");
    expect(within(card).queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: "Check status" }));
    await waitFor(() => expect(listSshNodeServersMock).toHaveBeenCalledTimes(2));
  });

  it("offers no retry when the ssh client is missing", async () => {
    const card = await failWith("client-missing");
    expect(within(card).getByText(/install the openssh client/i)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /retry|refresh|check status/i })).not.toBeInTheDocument();
  });

  it("replaces a changed host key only after both fingerprints are shown and confirmed", async () => {
    listSshNodeServersMock.mockResolvedValue([{ nodeId: "games-1", serverId: "cs2" }]);
    replaceSshHostKeyMock.mockResolvedValue(undefined);
    const card = await failWith("host-key-changed");

    expect(await within(card).findByText("SHA256:oldold")).toBeInTheDocument();
    expect(within(card).getByText("SHA256:newnew")).toBeInTheDocument();
    expect(within(card).getByText("ssh-rsa")).toBeInTheDocument();
    expect(within(card).getByText("ssh-ed25519")).toBeInTheDocument();
    expect(readSshHostKeyChangeMock).toHaveBeenCalledWith("games-1");
    expect(within(card).queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();

    await userEvent.click(within(card).getByRole("button", { name: "Replace trusted key" }));
    expect(replaceSshHostKeyMock).not.toHaveBeenCalled();
    await userEvent.click(within(card).getByRole("button", { name: "Keep the old key" }));
    expect(replaceSshHostKeyMock).not.toHaveBeenCalled();

    await userEvent.click(within(card).getByRole("button", { name: "Replace trusted key" }));
    await userEvent.click(within(card).getByRole("button", { name: "Yes, replace the trusted key" }));

    expect(replaceSshHostKeyMock).toHaveBeenCalledTimes(1);
    expect(replaceSshHostKeyMock).toHaveBeenCalledWith("games-1", "SHA256:oldold", "SHA256:newnew");
    expect(await within(card).findByRole("link", { name: "cs2" })).toBeInTheDocument();
    expect(within(card).queryByText("SHA256:oldold")).not.toBeInTheDocument();
  });

  it("shows why a key replacement was refused and offers it again only after a rescan", async () => {
    replaceSshHostKeyMock.mockRejectedValue(new Error("games.example now offers a different key."));
    const card = await failWith("host-key-changed");
    await userEvent.click(await within(card).findByRole("button", { name: "Replace trusted key" }));
    await userEvent.click(within(card).getByRole("button", { name: "Yes, replace the trusted key" }));

    expect(await within(card).findByText("games.example now offers a different key.")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /replace/i })).not.toBeInTheDocument();

    listSshNodeServersMock.mockRejectedValueOnce(new SshNodeError("changed again", "host-key-changed", {}));
    await userEvent.click(within(card).getByRole("button", { name: "Refresh servers" }));
    expect(await within(card).findByRole("button", { name: "Replace trusted key" })).toBeInTheDocument();
    expect(readSshHostKeyChangeMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the changed-key warning when the new key cannot be read", async () => {
    readSshHostKeyChangeMock.mockRejectedValue(new Error("No SSH host key was offered by games.example."));
    const card = await failWith("host-key-changed", "games.example's host key has changed. Someone may be intercepting the connection.");

    expect(await within(card).findByText("No SSH host key was offered by games.example.")).toBeInTheDocument();
    expect(within(card).getByRole("alert")).toHaveTextContent(/intercepting the connection.*No SSH host key was offered/);
    expect(within(card).queryByRole("button", { name: /replace/i })).not.toBeInTheDocument();
  });

  it("keeps the changed-key warning when a replacement is refused", async () => {
    replaceSshHostKeyMock.mockRejectedValue(new Error("Nothing was replaced."));
    const card = await failWith("host-key-changed", "games.example's host key has changed. Someone may be intercepting the connection.");
    await userEvent.click(await within(card).findByRole("button", { name: "Replace trusted key" }));
    await userEvent.click(within(card).getByRole("button", { name: "Yes, replace the trusted key" }));

    expect(await within(card).findByText("Nothing was replaced.")).toBeInTheDocument();
    expect(within(card).getByRole("alert")).toHaveTextContent(/intercepting the connection.*Nothing was replaced/);
  });

  it("does not offer to replace a key with the one already trusted", async () => {
    readSshHostKeyChangeMock.mockResolvedValue({
      oldKeyType: "ssh-ed25519",
      oldFingerprint: "SHA256:same",
      newKeyType: "ssh-ed25519",
      newFingerprint: "SHA256:same",
    });
    const card = await failWith("host-key-changed");
    expect(await within(card).findByText(/matches the trusted one/i)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /replace/i })).not.toBeInTheDocument();
  });

  it("keeps the last known servers, marked with when they were seen", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    listSshNodeServersMock.mockResolvedValueOnce([{ nodeId: "games-1", serverId: "cs2" }])
      .mockRejectedValueOnce(new SshNodeError("games.example didn't respond in time.", "timed-out", {}));
    renderSection();
    await screen.findByRole("link", { name: "cs2" });
    expect(screen.queryByText(/Last seen/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Refresh servers" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("didn't respond in time");
    expect(screen.getByRole("link", { name: "cs2" })).toBeInTheDocument();
    expect(screen.getByText(/Last seen \d/)).toBeInTheDocument();
  });

  it("shows each check's result after Test connection", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    testSshNodeMock.mockResolvedValue(sshHealth({
      python: { ok: false, detail: "python3 3.9+ is required on games.example (found 3.8.10)", value: null },
      timeoutCmd: { ok: false, detail: "GNU timeout isn't available on games.example; status checks won't work until it's installed", value: null },
    }));
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    const list = await screen.findByRole("list", { name: "Connection check for Games" });
    const [connection, alphagsm, python, timeout, data] = within(list).getAllByRole("listitem");
    expect(testSshNodeMock).toHaveBeenCalledWith("games-1");
    expect(connection).toHaveTextContent("ConnectionOKConnected to games.example");
    expect(alphagsm).toHaveTextContent("AlphaGSMOKAlphaGSM 1.4.0 found at /usr/bin/alphagsm");
    expect(python).toHaveTextContent("PythonProblempython3 3.9+ is required on games.example (found 3.8.10)");
    expect(timeout).toHaveTextContent("GNU timeoutProblem");
    expect(data).toHaveTextContent("Data folderOK");
  });

  it("shows only the connection failure for a machine that can't be reached", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    const skipped = { ok: false, detail: "Not checked: the machine couldn't be checked over SSH.", value: null };
    testSshNodeMock.mockResolvedValue(sshHealth({
      reachable: { ok: false, failure: { kind: "dns-failed", message: "Can't find games.example. Check the address." } },
      alphagsm: skipped, python: skipped, timeoutCmd: skipped, dataPath: skipped,
    }));
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    const list = await screen.findByRole("list", { name: "Connection check for Games" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list).toHaveTextContent("ConnectionProblemCan't find games.example. Check the address.");
  });

  it("says when the check itself could not run and allows another try", async () => {
    listSshNodesMock.mockResolvedValue([sshNode()]);
    testSshNodeMock.mockRejectedValueOnce(new Error("The connection check on games.example didn't return a result."));
    renderSection();
    await userEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(
      "Connection check failed: The connection check on games.example didn't return a result.",
    ));
    await userEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("checks a machine after saving it and keeps it when the check fails", async () => {
    saveSshNodeMock.mockResolvedValue(sshNode());
    testSshNodeMock.mockRejectedValue(new Error("SSH connection check task failed."));
    renderSection();
    await userEvent.type(screen.getByLabelText("SSH user"), "operator");
    await userEvent.type(screen.getByLabelText("SSH host"), "games.example");
    await userEvent.click(screen.getByRole("button", { name: "Add SSH node" }));
    await waitFor(() => expect(screen.getByText("Connection check failed: SSH connection check task failed.")).toBeInTheDocument());
    expect(testSshNodeMock).toHaveBeenCalledWith("games-1");
    expect(screen.getByRole("heading", { name: "Games" })).toBeInTheDocument();
    expect(deleteSshNodeMock).not.toHaveBeenCalled();
  });
});
