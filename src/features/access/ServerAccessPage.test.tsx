import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ native: true, preview: false, list: vi.fn(), add: vi.fn(), remove: vi.fn(), request: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => mock.native }));
vi.mock("../demo/scenarios", () => ({ useScreenshotScenario: () => mock.preview ? { name: "local" } : null }));
vi.mock("./controlAccess", async original => ({ ...await original<typeof import("./controlAccess")>(), listControlProfiles: mock.list, importControlProfile: mock.add, removeControlProfile: mock.remove, requestControl: mock.request }));
import { ServerAccessPage } from "./ServerAccessPage";
const profile = { id: "profile-one", name: "Community", clientId: "me", socketPath: "/run/control.sock", nodeId: null };
const grant = { id: "grant-one", issuer: "owner", recipient: "me", parentId: null, resources: ["resource-one"], actions: ["status", "logs", "start"], expiresAt: 4102444800, canDelegate: true, depth: 2 };
const access = { resources: [{ id: "resource-one", name: "Valheim", kind: "container", actions: ["status", "logs", "start"], grants: ["grant-one"] }], grants: [grant] };
beforeEach(() => {
  vi.clearAllMocks(); mock.native = true; mock.preview = false;
  mock.list.mockResolvedValue([profile]); mock.add.mockResolvedValue(profile); mock.remove.mockResolvedValue(undefined);
  mock.request.mockImplementation(async (_id: string, operation: string) => operation === "access.list" ? access : operation === "server.logs" ? { text: "server ready" } : operation === "server.status" ? { running: false, containerId: null } : { id: "job-one", status: "completed" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
function view() { return render(<MemoryRouter><ServerAccessPage /></MemoryRouter>); }
describe("Server access", () => {
  it("shows only authorized servers and permitted plain English actions", async () => {
    view(); expect(await screen.findByRole("heading", { name: "Valheim" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restart" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(mock.request).toHaveBeenCalledWith("profile-one", "server.start", { resourceId: "resource-one", grantId: "grant-one" }));
    expect(await screen.findByText(/Job job-one: completed/)).toBeVisible();
  });
  it("clears the one-time profile text before native import settles", async () => {
    let finish!: (value: typeof profile) => void;
    mock.add.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    view(); await screen.findByRole("heading", { name: "Valheim" });
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Community" } });
    fireEvent.change(screen.getByLabelText("One-time access profile"), { target: { value: "private-import" } });
    fireEvent.click(screen.getByRole("button", { name: "Save access profile" }));
    expect(screen.getByLabelText("One-time access profile")).toHaveValue("");
    expect(mock.add).toHaveBeenCalledWith("Community", "private-import");
    await act(async () => finish(profile));
    expect(localStorage.length).toBe(0);
  });
  it("clears servers and logs on denial without using the admin transport", async () => {
    view(); await screen.findByRole("heading", { name: "Valheim" });
    fireEvent.click(screen.getByRole("button", { name: "View logs" }));
    expect(await screen.findByText("server ready")).toBeVisible();
    mock.request.mockRejectedValue(new Error("Server access was denied or revoked."));
    fireEvent.click(screen.getByRole("button", { name: "Refresh access" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Valheim" })).not.toBeInTheDocument());
    expect(screen.queryByText("server ready")).not.toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(/denied or revoked/);
  });
  it("shares a narrower subset of the selected parent grant", async () => {
    view(); await screen.findByRole("heading", { name: "Valheim" });
    fireEvent.change(screen.getByLabelText("Recipient client ID"), { target: { value: "friend" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "View status" }));
    fireEvent.click(screen.getByRole("button", { name: "Share selected access" }));
    await waitFor(() => expect(mock.request).toHaveBeenCalledWith("profile-one", "grant.issue", expect.objectContaining({ recipient: "friend", resources: ["resource-one"], actions: ["status"], parentId: "grant-one", canDelegate: false, depth: 1 })));
    expect(screen.queryByRole("checkbox", { name: "Stop server" })).not.toBeInTheDocument();
  });
  it("expires visible data once the freshness window passes when the access refresh stalls", async () => {
    vi.useFakeTimers();
    await act(async () => { view(); });
    expect(screen.getByRole("heading", { name: "Valheim" })).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View logs" })); });
    expect(screen.getByText("server ready")).toBeVisible();
    mock.request.mockImplementation(() => new Promise(() => undefined));
    await act(async () => { await vi.advanceTimersByTimeAsync(12_500); });
    expect(screen.getByRole("heading", { name: "Valheim" })).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(screen.queryByRole("heading", { name: "Valheim" })).not.toBeInTheDocument();
    expect(screen.queryByText("server ready")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/could not be refreshed/);
  });
  it("measures cached access lifetime from request start rather than response receipt", async () => {
    vi.useFakeTimers();
    await act(async () => { view(); });
    expect(screen.getByRole("heading", { name: "Valheim" })).toBeVisible();
    let finish!: (value: typeof access) => void;
    mock.request.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    // The second poll starts at 2 s and answers at 13 s, inside the 12 s native timeout.
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); finish(access); });
    expect(screen.getByRole("heading", { name: "Valheim" })).toBeVisible();
    mock.request.mockImplementation(() => new Promise(() => undefined));
    // Valid until 2 s + 15 s = 17 s, not 13 s + 15 s.
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    expect(screen.queryByRole("heading", { name: "Valheim" })).not.toBeInTheDocument();
  });
  it("discards an authorization response that arrives after its request deadline", async () => {
    vi.useFakeTimers();
    let finish!: (value: typeof access) => void;
    mock.request.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { view(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_500); finish(access); });
    expect(screen.queryByRole("heading", { name: "Valheim" })).not.toBeInTheDocument();
  });
  it("keeps access usable across several refreshes that each take three seconds", async () => {
    vi.useFakeTimers();
    mock.request.mockImplementation((_id: string, operation: string) => operation === "access.list"
      ? new Promise(resolve => { setTimeout(() => resolve(access), 3_000); })
      : Promise.resolve(operation === "server.logs" ? { text: "server ready" } : { id: "job-one", status: "completed" }));
    await act(async () => { view(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(screen.getByRole("heading", { name: "Valheim" })).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View logs" })); });
    for (let second = 0; second < 20; second += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(screen.getByRole("heading", { name: "Valheim" })).toBeVisible();
      expect(screen.queryByText(/could not be refreshed/)).not.toBeInTheDocument();
      expect(screen.getByText("server ready")).toBeVisible();
    }
    expect(mock.request.mock.calls.filter(call => call[1] === "access.list").length).toBeGreaterThanOrEqual(5);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start" })); });
    expect(mock.request).toHaveBeenCalledWith("profile-one", "server.start", { resourceId: "resource-one", grantId: "grant-one" });
    expect(screen.getByText(/Job job-one: completed/)).toBeVisible();
  });
  it("keeps the job and logs when only a server's runtime container changes", async () => {
    vi.useFakeTimers();
    const runtime = (containerId: string, incarnation: number) => ({ ...access, resources: access.resources.map(resource => ({ ...resource, containerId, incarnation })) });
    let current = runtime("a".repeat(64), 1);
    let finishStart!: (value: { id: string; status: string }) => void;
    mock.request.mockImplementation((_id: string, operation: string) => operation === "access.list" ? Promise.resolve(current)
      : operation === "server.logs" ? Promise.resolve({ text: "server ready" })
      : operation === "server.start" ? new Promise(resolve => { finishStart = resolve; })
      : Promise.resolve({ id: "job-one", status: "completed" }));
    await act(async () => { view(); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View logs" })); });
    expect(screen.getByText("server ready")).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start" })); });
    // Starting the server replaces its container while the start request is still answering.
    current = runtime("b".repeat(64), 2);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    await act(async () => { finishStart({ id: "job-one", status: "completed" }); });
    expect(screen.getByText(/Job job-one: completed/)).toBeVisible();
    expect(screen.getByText("server ready")).toBeVisible();
    current = runtime("c".repeat(64), 3);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(screen.getByText(/Job job-one: completed/)).toBeVisible();
    expect(screen.getByText("server ready")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Valheim" })).toBeVisible();
  });
  it("clears the job and logs when a grant disappears between refreshes", async () => {
    vi.useFakeTimers();
    let current: unknown = access;
    mock.request.mockImplementation((_id: string, operation: string) => Promise.resolve(operation === "access.list" ? current
      : operation === "server.logs" ? { text: "server ready" } : { id: "job-one", status: "completed" }));
    await act(async () => { view(); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "View logs" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Start" })); });
    expect(screen.getByText(/Job job-one: completed/)).toBeVisible();
    expect(screen.getByText("server ready")).toBeVisible();
    current = { resources: [{ ...access.resources[0], grants: [] }], grants: [] };
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(screen.queryByText(/Job job-one/)).not.toBeInTheDocument();
    expect(screen.queryByText("server ready")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
  });
  it("can revoke an issued child grant without treating it as a grant to operate servers", async () => {
    mock.request.mockImplementation(async (_id: string, operation: string) => operation === "access.list" ? { ...access, issuedGrants: [{ ...grant, id: "child", issuer: "me", recipient: "friend", parentId: "grant-one", canDelegate: false, depth: 1 }] } : { revoked: true });
    view(); await screen.findByRole("heading", { name: "Valheim" });
    fireEvent.click(screen.getByRole("button", { name: "Revoke child" }));
    await waitFor(() => expect(mock.request).toHaveBeenCalledWith("profile-one", "grant.revoke", { grantId: "child" }));
  });
  it("labels inactive issued grants and keeps them out of operational permissions", async () => {
    mock.request.mockImplementation(async () => ({ ...access, issuedGrants: [{ ...grant, id: "inactive-child", issuer: "me", recipient: "friend", parentId: "grant-one", active: false, canDelegate: false, depth: 1 }] }));
    view(); await screen.findByRole("heading", { name: "Valheim" });
    expect(screen.getByText(/friend.*Inactive/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Revoke inactive-child" })).toBeEnabled();
  });
  it.each(["browser", "preview"])("makes no native requests in %s", mode => {
    mock.native = mode !== "browser"; mock.preview = mode === "preview"; view();
    expect(screen.getByText(/Open the desktop app outside preview/)).toBeVisible();
    expect(mock.list).not.toHaveBeenCalled(); expect(mock.request).not.toHaveBeenCalled();
  });
});
