import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecovery } from "./ActivityRecovery";
import { createJobRecord, finalizeJobRecord } from "./jobStore";
import { readSetupDraft, saveSetupDraft } from "../setup/setupDraft";

const native = vi.hoisted(() => ({ inspect: vi.fn(), requirements: vi.fn(), start: vi.fn(), setup: vi.fn() }));
vi.mock("../setup/installationApi", () => ({ inspectLocalServerInstallation: native.inspect }));
vi.mock("../setup/gameRequirementsApi", () => ({ inspectLocalGameRequirements: native.requirements }));
vi.mock("../setup/setupApi", () => ({ setupLocalServerStreaming: native.setup }));
vi.mock("./useJobStream", () => ({ useJobStream: () => ({ startJob: native.start }) }));
vi.mock("./streamingJobRegistry", () => ({ streamingJobRegistry: { getSnapshot: () => ({ activeJobs: [] }) } }));
const job = finalizeJobRecord(createJobRecord("create", {
  serverId: "friday", target: { transport: "local" }, install: { moduleId: "factorio", runSetup: true },
}), 1);
const report = { serverId: "friday", moduleId: "factorio", operationStatus: "interrupted", registration: "registered", payloadStatus: "missing", runtimeStatus: "unknown", message: "Game files are missing. Retry setup on this instance." };
function show() { render(<MemoryRouter><ActivityRecovery job={job} target={{ transport: "local" }} serverId="friday" /></MemoryRouter>); }
beforeEach(() => {
  localStorage.clear();
  native.inspect.mockReset(); native.start.mockReset(); native.requirements.mockReset(); native.setup.mockReset();
  native.requirements.mockResolvedValue({ moduleId: "factorio", fields: [], unsupportedInputs: [], requiresManualSetup: false, requirementsKnown: false, directoryRequiresPort: false, agreement: null });
});
afterEach(cleanup);

describe("local installation recovery", () => {
  it("checks the saved operation and installed payload before offering a retry", async () => {
    native.inspect.mockResolvedValue(report);
    show();
    expect(screen.queryByRole("button", { name: "Retry setup" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await screen.findByText(/Additional requirements remain unverified/i);
    fireEvent.click(retry);
    expect(native.inspect).toHaveBeenCalledWith("friday", job.id, job.startedAt);
    expect(native.start).toHaveBeenCalledWith("setup", "friday", "friday", expect.any(Function), { transport: "local" }, expect.objectContaining({ moduleId: "factorio", runSetup: true }));
  });

  it("requires fresh custom Minecraft consent before retrying the registered server's setup", async () => {
    saveSetupDraft({ destination: "local", moduleId: "minecraft.custom", instanceId: "friday", desiredName: "Friday", step: "download", operationId: job.id });
    native.inspect.mockResolvedValue({ ...report, moduleId: "minecraft.custom" });
    native.requirements.mockResolvedValue({ moduleId: "minecraft.custom", fields: [], unsupportedInputs: [], requiresManualSetup: false, requirementsKnown: false, directoryRequiresPort: false, agreement: "minecraftEula" });
    native.start.mockImplementation(async (_command, _serverId, _name, runner) => { await runner("retry-custom"); return "retry-custom"; });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expect(native.setup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /I have read and accept the Minecraft EULA/ }));
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    await waitFor(() => expect(native.setup).toHaveBeenCalledWith("retry-custom", "friday", true, undefined));
    expect(localStorage.getItem("alphagsm.guidedSetupDrafts")).not.toContain("eula");
  });

  it("opens verified files without turning the interrupted operation into a success", async () => {
    native.inspect.mockResolvedValue({ ...report, payloadStatus: "installed", message: "Installed game files were verified." });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    expect(await screen.findByRole("link", { name: "Check connection" })).toHaveAttribute("href", "/servers/friday?source=local");
    expect(screen.queryByRole("button", { name: "Retry setup" })).not.toBeInTheDocument();
    expect(native.start).not.toHaveBeenCalled();
    expect(job.status).toBe("failed");
  });

  it("waits for a worker that is still active even when the saved job failed", async () => {
    native.inspect.mockResolvedValue({ ...report, operationStatus: "active", message: "An operation is still active. Wait for it to finish." });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    await screen.findByText(/operation is still active/i);
    expect(screen.queryByRole("button", { name: "Retry setup" })).not.toBeInTheDocument();
    expect(native.start).not.toHaveBeenCalled();
  });

  it("keeps an unknown payload honest and permits setup only on a verified registration", async () => {
    native.inspect.mockResolvedValue({ ...report, registration: "unknown", payloadStatus: "unknown", message: "The definition could not be read." });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    await screen.findByText(/definition could not be read/i);
    expect(screen.queryByRole("button", { name: "Retry setup" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open server" })).not.toBeInTheDocument();
  });

  it("checks the registered module's setup requirements before retrying a partial download", async () => {
    native.inspect.mockResolvedValue(report);
    native.requirements.mockResolvedValue({ moduleId: "factorio", fields: [], unsupportedInputs: ["license"], requiresManualSetup: true, requirementsKnown: false, directoryRequiresPort: false, agreement: null });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    await screen.findByText(/Guided download is unavailable/i);
    expect(screen.getByRole("button", { name: "Retry setup" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Retry setup" }));
    expect(native.start).not.toHaveBeenCalled();
  });

  it("associates the matching setup draft with its accepted retry operation", async () => {
    const draft = saveSetupDraft({ destination: "local", moduleId: "factorio", instanceId: "friday", desiredName: "Friday night", step: "download", operationId: job.id });
    native.inspect.mockResolvedValue(report);
    native.start.mockResolvedValue("retry-operation");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    await waitFor(() => expect(readSetupDraft("local")).toEqual({ ...draft, operationId: "retry-operation", step: "download" }));
    expect(job.status).toBe("failed");
  });

  it("leaves another instance and another machine's draft untouched", async () => {
    const other = saveSetupDraft({ destination: "local", moduleId: "factorio", instanceId: "saturday", desiredName: "Saturday", step: "prepare" });
    const remote = saveSetupDraft({ destination: "ssh:other", moduleId: "factorio", instanceId: "friday", desiredName: "Remote Friday", step: "download", operationId: job.id });
    native.inspect.mockResolvedValue(report);
    native.start.mockResolvedValue("retry-operation");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    await waitFor(() => expect(native.start).toHaveBeenCalledTimes(1));
    expect(readSetupDraft("local")).toEqual(other);
    expect(readSetupDraft("ssh:other")).toEqual(remote);
  });

  it("submits once and preserves a replacement draft while acceptance is pending", async () => {
    saveSetupDraft({ destination: "local", moduleId: "factorio", instanceId: "friday", desiredName: "Friday", step: "download", operationId: job.id });
    let accept!: (id: string) => void;
    native.inspect.mockResolvedValue(report);
    native.start.mockImplementation(() => new Promise<string>((resolve) => { accept = resolve; }));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(native.start).toHaveBeenCalledTimes(1);
    const replacement = saveSetupDraft({ destination: "local", moduleId: "factorio", instanceId: "saturday", desiredName: "Saturday", step: "choose" });
    await act(async () => accept("retry-operation"));
    expect(readSetupDraft("local")).toEqual(replacement);
  });

  it.each(["declined", "rejected"])("retains the draft when a retry is %s", async (outcome) => {
    const draft = saveSetupDraft({ destination: "local", moduleId: "factorio", instanceId: "friday", desiredName: "Friday", step: "download", operationId: job.id });
    native.inspect.mockResolvedValue(report);
    if (outcome === "rejected") native.start.mockRejectedValue(new Error("Native acceptance failed"));
    else native.start.mockResolvedValue(null);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await waitFor(() => expect(retry).toBeEnabled());
    await act(async () => fireEvent.click(retry));
    expect(readSetupDraft("local")).toEqual(draft);
    if (outcome === "rejected") expect(screen.getByRole("alert")).toHaveTextContent("Setup could not be started");
  });

  it("keeps a newer checkpoint for the same instance", async () => {
    const draft = saveSetupDraft({ destination: "local", moduleId: "factorio", instanceId: "friday", desiredName: "Friday", step: "download", operationId: job.id });
    let accept!: (id: string) => void;
    native.inspect.mockResolvedValue(report);
    native.start.mockImplementation(() => new Promise<string>((resolve) => { accept = resolve; }));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    const newer = saveSetupDraft({ ...draft, operationId: "newer-operation" });
    await act(async () => accept("retry-operation"));
    expect(readSetupDraft("local")).toEqual(newer);
  });
});
