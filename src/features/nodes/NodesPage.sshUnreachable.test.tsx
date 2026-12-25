import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isTauriRuntime } from "../../platform/runtime";
import { NodesPage } from "./NodesPage";

afterEach(cleanup);

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const changed = "This can mean the server was rebuilt — or that someone is intercepting the connection. Don't continue unless you expected this.";

// One row per failure kind: the card, its message, and the next step it offers.
const cases: [kind: string, card: string, message: string, action: { button?: string; text?: string }][] = [
  ["host-key-unknown", "New machine", "new.example.com's host key isn't trusted yet. Review its fingerprint to trust it.", { button: "Trust this host key" }],
  ["host-key-changed", "Rebuilt machine", `rebuilt.example.com's host key has changed since you trusted it. ${changed}`, { button: "Replace trusted key" }],
  ["jump-host-key", "Behind a new jump host", "The jump host jump.example.com's host key isn't trusted yet. Add jump.example.com as a machine and review its fingerprint first.", { text: "Add and trust the jump machine first, or change the jump under Edit connection. Then refresh." }],
  ["jump-host-key-changed", "Behind a rebuilt jump host", `The jump host bastion.example.com's host key has changed since you trusted it. ${changed}`, { text: "Review the key on the jump machine's own entry, or change the jump under Edit connection. This machine's key is not affected." }],
  ["auth-rejected", "Key rejected", "locked.example.com rejected the SSH key for operator. Check the key or user in this machine's connection settings.", { text: "Check the key or user under Edit connection." }],
  ["dns-failed", "Unknown address", "Can't find typo.example.com. Check the address.", { text: "Check the address under Edit connection." }],
  ["refused", "SSH not running", "192.0.2.10 refused the connection on port 22. Is SSH running there?", { button: "Retry connection" }],
  ["unreachable", "No route", "192.0.2.20 can't be reached from this computer (network unreachable).", { button: "Retry connection" }],
  ["timed-out", "Not answering", "192.0.2.30 didn't respond in time. It may be offline or blocked by a firewall.", { button: "Retry connection" }],
  ["connection-lost", "Dropped connection", "The connection to flaky.example.com was lost.", { button: "Retry connection" }],
  ["still-running", "Slow command", "start on busy.example.com didn't finish within 900 s. It may still be running there — check its status before trying again.", { button: "Check status" }],
  ["client-missing", "No SSH client", "OpenSSH client was not found. Install the ssh client and try the node again.", { text: "Install the OpenSSH client on this computer, then restart AlphaGSM Desktop." }],
  ["remote-command-missing", "AlphaGSM not found", "alphagsm wasn't found on bare.example.com. Set the full path in this machine's connection settings.", { text: "Set the full path of the remote binary under Edit connection." }],
  ["remote-path-missing", "Data folder missing", "The AlphaGSM data folder .alphagsm/conf doesn't exist on the remote machine.", { text: "Correct the remote data path under Edit connection." }],
];

describe("Nodes page in the ssh-unreachable preview", () => {
  it.each(cases)("shows the %s message and next step", (_kind, name, message, action) => {
    render(<MemoryRouter initialEntries={["/nodes?scenario=ssh-unreachable"]}><NodesPage /></MemoryRouter>);
    const card = within(screen.getByRole("heading", { name }).closest("article")!);
    expect(card.getByRole("alert")).toHaveTextContent(message);
    if (action.button) expect(card.getByRole("button", { name: action.button })).toBeDisabled();
    if (action.text) expect(card.getByText(action.text)).toBeInTheDocument();
    if (action.button !== "Trust this host key") expect(card.queryByRole("button", { name: "Trust this host key" })).not.toBeInTheDocument();
    if (action.button !== "Replace trusted key") expect(card.queryByRole("button", { name: "Replace trusted key" })).not.toBeInTheDocument();
  });

  it("shows both fingerprints for a changed key, and offers no retry without a client", () => {
    render(<MemoryRouter initialEntries={["/nodes?scenario=ssh-unreachable"]}><NodesPage /></MemoryRouter>);
    const card = (name: string) => within(screen.getByRole("heading", { name }).closest("article")!);
    expect(card("Rebuilt machine").getByText("Trusted fingerprint")).toBeInTheDocument();
    expect(card("Rebuilt machine").getByText("Offered now")).toBeInTheDocument();
    expect(card("No SSH client").queryByRole("button", { name: /retry|refresh|check status/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Preview only/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add SSH node" })).not.toBeInTheDocument();
  });
});

describe("the ssh-unreachable preview inside the desktop app", () => {
  const sshCalls = () => invoke.mock.calls.map(([command]) => String(command)).filter((command) => /ssh/i.test(command));

  beforeEach(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => command === "list_ssh_nodes"
      ? [{ id: "games-1", name: "Games", user: "operator", host: "server.example.com", port: 22, identityFile: null, jump: null, remoteBin: "alphagsm", remoteDataPath: ".alphagsm/conf", remoteApiPort: null }]
      : command === "list_ssh_node_servers" ? []
      : command === "read_sector_alpha_status" ? { authenticated: false } : null);
  });
  afterEach(() => { delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; });

  // The scenario is honoured in Tauri mode: fixtures only, so no SSH or host key command can run.
  it("shows the fixtures with every card button disabled and runs no SSH command", async () => {
    expect(isTauriRuntime()).toBe(true);
    render(<MemoryRouter initialEntries={["/nodes?scenario=ssh-unreachable"]}><NodesPage /></MemoryRouter>);
    const cards = cases.map(([, name]) => screen.getByRole("heading", { name }).closest("article")!);
    const buttons = cards.flatMap((card) => within(card).getAllByRole("button"));
    for (const button of buttons) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(screen.queryByRole("button", { name: "Add SSH node" })).not.toBeInTheDocument();
    // Let any effect or click handler reach its native call before checking.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sshCalls()).toEqual([]);
  });

  it("keeps the action buttons enabled without a scenario", async () => {
    render(<MemoryRouter initialEntries={["/nodes"]}><NodesPage /></MemoryRouter>);
    const card = within((await screen.findByRole("heading", { name: "Games" })).closest("article")!);
    await waitFor(() => {
      for (const name of ["Edit connection", "Remove Games", "Refresh servers", "Test connection"]) {
        expect(card.getByRole("button", { name })).toBeEnabled();
      }
    });
    expect(sshCalls()).toContain("list_ssh_nodes");
  });
});
