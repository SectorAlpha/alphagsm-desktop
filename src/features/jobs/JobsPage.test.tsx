import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobsPage } from "./JobsPage";
import { streamingJobRegistry } from "./streamingJobRegistry";
import { finalizeJobRecord, createJobRecord } from "./jobStore";

const native = vi.hoisted(() => ({ enabled: false, list: vi.fn(), setup: vi.fn() }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => native.enabled }));
vi.mock("../nodes/sshNodes", () => ({ listSshNodeServers: native.list, setupSshServerStreaming: native.setup }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
beforeEach(() => { native.enabled = false; native.list.mockReset(); native.setup.mockReset(); });
afterEach(cleanup);
afterEach(() => localStorage.clear());

beforeEach(() => streamingJobRegistry.clearHistory());
afterEach(() => streamingJobRegistry.clearHistory());

describe("JobsPage", () => {
  it("observes preview history added elsewhere and clears it across remounts", () => {
    streamingJobRegistry.addHistoryJob(finalizeJobRecord(createJobRecord("external-preview"), 0));
    const view = render(<MemoryRouter><JobsPage /></MemoryRouter>);
    expect(screen.getByText("external-preview")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear History" }));
    view.unmount();
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    expect(screen.queryByText("external-preview")).not.toBeInTheDocument();
    expect(screen.getByText(/No active or recent jobs/i)).toBeInTheDocument();
  });

  it("puts active downloads, recent failures and history in operational order", () => {
    const success = finalizeJobRecord(createJobRecord("create", { serverId: "loop", target: { transport: "ssh", nodeId: "west" }, install: { moduleId: "rust", runSetup: false } }), 0);
    const failure = finalizeJobRecord(createJobRecord("setup", { serverId: "loop", target: { transport: "ssh", nodeId: "east" } }), 1);
    streamingJobRegistry.addHistoryJob(failure);
    streamingJobRegistry.addHistoryJob(success);
    streamingJobRegistry.addHistoryJob(finalizeJobRecord(createJobRecord("legacy", { serverId: "loop" }), 0));
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Downloads & Activity", level: 2 })).toBeInTheDocument();
    const failed = screen.getByRole("region", { name: "Failed operations" });
    const history = screen.getByRole("region", { name: "History" });
    expect(failed.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(history).getByText("Registered")).toBeInTheDocument();
    expect(within(history).getAllByRole("link", {name: "Open server"})).toHaveLength(1);
    expect(within(history).getByRole("link", {name: "Open server"})).toHaveAttribute("href", "/nodes/ssh/west/servers/loop");
    expect(native.list).not.toHaveBeenCalled();
  });

  it("rechecks the exact SSH instance and retries setup without creating another server", async () => {
    native.enabled = true;
    native.list.mockRejectedValueOnce(new Error("Host unavailable"))
      .mockResolvedValueOnce([{ nodeId: "other", serverId: "main" }])
      .mockResolvedValueOnce([{ nodeId: "west", serverId: "main" }]);
    native.setup.mockRejectedValueOnce(new Error("Fixture setup error"));
    const failed = finalizeJobRecord(createJobRecord("create", {serverId:"main",target:{transport:"ssh",nodeId:"west"},install:{moduleId:"rust",runSetup:true}}), 8);
    streamingJobRegistry.addHistoryJob(failed);
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", {name: "Check registration"}));
    await screen.findByText("Host unavailable");
    fireEvent.click(screen.getByRole("button", {name: "Check again"}));
    await screen.findByText(/registration.*not found/i);
    expect(screen.queryByRole("button", {name:"Retry setup"})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: "Check again"}));
    fireEvent.click(await screen.findByRole("button", {name:"Retry setup"}));
    await waitFor(() => expect(native.setup).toHaveBeenCalledWith(expect.any(String),"west","main"));
    expect(native.list.mock.calls).toEqual([["west"], ["west"], ["west"]]);
    await waitFor(() => expect(streamingJobRegistry.getSnapshot().history[0]?.error).toBe("Fixture setup error"));
    expect(native.setup).toHaveBeenCalledTimes(1);
  });

  it("offers setup recovery for a cancelled install", () => {
    native.enabled = true;
    const cancelled = finalizeJobRecord(createJobRecord("create", { serverId: "main", target: { transport: "ssh", nodeId: "west" }, install: { moduleId: "rust", runSetup: true } }), null, true);
    streamingJobRegistry.addHistoryJob(cancelled);
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    expect(screen.queryByRole("region", { name: "Failed operations" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "History" })).getByRole("button", { name: "Check registration" })).toBeInTheDocument();
  });

  it("moves an old install failure into history after a newer setup on that instance", () => {
    native.enabled = true;
    const target = { transport: "ssh" as const, nodeId: "west" };
    const install = { moduleId: "rust", runSetup: true };
    const failure = finalizeJobRecord(createJobRecord("create", { serverId: "arena", target, install }), 1);
    const unrelated = finalizeJobRecord(createJobRecord("setup", { serverId: "arena", target: { ...target, nodeId: "east" } }), 1);
    const success = finalizeJobRecord(createJobRecord("setup", { serverId: "arena", target, install }), 0);
    streamingJobRegistry.addHistoryJob(failure);
    streamingJobRegistry.addHistoryJob(unrelated);
    streamingJobRegistry.addHistoryJob(success);
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    const history = screen.getByRole("region", { name: "History" });
    expect(within(history).getAllByRole("listitem")).toHaveLength(2);
    const failed = screen.getByRole("region", { name: "Failed operations" });
    expect(within(failed).getAllByRole("listitem")).toHaveLength(1);
    expect(within(failed).getByText(/east/, { selector: ".job-entry-meta" })).toBeInTheDocument();
    expect(within(history).queryByRole("button", { name: "Check registration" })).not.toBeInTheDocument();
  });

  it("keeps historical create output when its original setup intent is unknown", () => {
    native.enabled = true;
    const target = { transport: "ssh" as const, nodeId: "east" };
    const legacy = finalizeJobRecord(createJobRecord("create", { serverId: "world", target }), 1);
    streamingJobRegistry.addHistoryJob(legacy);
    render(<MemoryRouter><JobsPage /></MemoryRouter>);
    expect(screen.getByText("create")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check registration" })).not.toBeInTheDocument();
  });
  it("labels demo creation as a preview in browser mode", () => {
    render(
      <MemoryRouter>
        <JobsPage />
      </MemoryRouter>,
    );

    // Browser demonstrations remain explicitly labelled as preview jobs.
    expect(screen.getByRole("button", { name: "Add Preview Job" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Run Live Job/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add Preview Job" }));
    expect(screen.getByText("Demo Server")).toBeInTheDocument();
  });


  it("links to server selection while preserving the preview scenario", () => {
    render(<MemoryRouter initialEntries={["/jobs?scenario=local"]}><JobsPage /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Choose a server" })).toHaveAttribute("href", "/servers?scenario=local");
    expect(screen.getByText(/saved job history on this device/i)).toBeInTheDocument();
    expect(screen.queryByText(/Every meaningful AlphaGSM action runs as a traceable job/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Active Job Feed" })).not.toBeInTheDocument();
  });

  it("shows the empty timeline state initially", () => {
    render(
      <MemoryRouter>
        <JobsPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/No active or recent jobs/i)).toBeInTheDocument();
  });

  it("does not show an Archive Result button", () => {
    render(
      <MemoryRouter>
        <JobsPage />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("button", { name: /Archive Result/i })).not.toBeInTheDocument();
  });
});

vi.mock("../setup/deviceState", () => ({ queueDeviceState: vi.fn(), persistDeviceState: vi.fn(async () => undefined) }));
