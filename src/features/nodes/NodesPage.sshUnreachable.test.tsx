import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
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

  it("shows both fingerprints for a changed key, offers no retry without a client, and calls nothing native", () => {
    render(<MemoryRouter initialEntries={["/nodes?scenario=ssh-unreachable"]}><NodesPage /></MemoryRouter>);
    const card = (name: string) => within(screen.getByRole("heading", { name }).closest("article")!);
    expect(card("Rebuilt machine").getByText("Trusted fingerprint")).toBeInTheDocument();
    expect(card("Rebuilt machine").getByText("Offered now")).toBeInTheDocument();
    expect(card("No SSH client").queryByRole("button", { name: /retry|refresh|check status/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Preview only/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add SSH node" })).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });
});
