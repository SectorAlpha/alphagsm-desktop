import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityRecovery, RegisteredServerDownload } from "./ActivityRecovery";
import { createJobRecord, finalizeJobRecord, loadJobHistory, type JobRecord, type JobTarget } from "./jobStore";
import { readSetupDraft, saveSetupDraft } from "../setup/setupDraft";
import { getServerDisplayName, saveServerDisplayName } from "../servers/serverNames";
import { hydrateDeviceState, persistDeviceState } from "../setup/deviceState";

const native = vi.hoisted(() => ({ inspect: vi.fn(), requirements: vi.fn(), start: vi.fn(), setup: vi.fn(), sshList: vi.fn(), sshSetup: vi.fn(), invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("../setup/installationApi", () => ({ inspectLocalServerInstallation: native.inspect }));
vi.mock("../setup/gameRequirementsApi", () => ({ inspectLocalGameRequirements: native.requirements }));
vi.mock("../setup/setupApi", () => ({ setupLocalServerStreaming: native.setup }));
vi.mock("../nodes/sshNodes", () => ({ listSshNodeServers: native.sshList, setupSshServerStreaming: native.sshSetup }));
vi.mock("./useJobStream", () => ({ useJobStream: () => ({ startJob: native.start }) }));
vi.mock("./streamingJobRegistry", () => ({ streamingJobRegistry: { getSnapshot: () => ({ activeJobs: [] }) } }));
const job = finalizeJobRecord(createJobRecord("create", {
  serverId: "friday", target: { transport: "local" }, install: { moduleId: "factorio", runSetup: true },
}), 1);
const report = { serverId: "friday", moduleId: "factorio", operationStatus: "interrupted", registration: "registered", payloadStatus: "missing", runtimeStatus: "unknown", message: "Game files are missing. Retry setup on this instance." };
function show() { render(<MemoryRouter><ActivityRecovery job={job} target={{ transport: "local" }} serverId="friday" /></MemoryRouter>); }
let durableState: Record<string, string>;
beforeEach(() => {
  localStorage.clear();
  durableState = {};
  native.invoke.mockReset();
  native.invoke.mockImplementation(async (command, args) => {
    if (command === "save_guided_state") durableState = { ...args.values };
    return command === "load_guided_state" ? { ...durableState } : undefined;
  });
  native.inspect.mockReset(); native.start.mockReset(); native.requirements.mockReset(); native.setup.mockReset();
  native.requirements.mockResolvedValue({ moduleId: "factorio", fields: [], unsupportedInputs: [], requiresManualSetup: false, requirementsKnown: false, directoryRequiresPort: false, agreement: null });
});
afterEach(cleanup);

describe("friendly names after interrupted setup", () => {
  const local = { transport: "local" } as const;
  function recoveredJob(target: JobTarget = local, moduleId: string | null = "factorio", name = "Friday Night") {
    return finalizeJobRecord(createJobRecord("create", {
      serverId: "friday", serverName: name, target,
      ...(moduleId ? { install: { moduleId, runSetup: true } } : {}),
    }), 1);
  }
  function renderRecovery(record: JobRecord, target = record.target!) {
    return render(<MemoryRouter><ActivityRecovery job={record} target={target} serverId="friday" /></MemoryRouter>);
  }
  async function check(record: JobRecord) {
    renderRecovery(record);
    fireEvent.click(screen.getByRole("button", { name: record.target?.transport === "ssh" ? "Check registration" : "Check installation" }));
  }

  it("restores a saved name after restart and keeps it through an Activity retry and another restart", async () => {
    const original = recoveredJob();
    localStorage.setItem("alphagsm.jobHistory", JSON.stringify([original]));
    saveServerDisplayName({ transport: "ssh", nodeId: "west" }, "friday", "West Friday");
    await persistDeviceState();
    localStorage.clear();
    await hydrateDeviceState();
    const restored = loadJobHistory()[0];
    native.inspect.mockResolvedValue(report);
    native.start.mockResolvedValue("recovered-setup");
    await check(restored);
    const retry = await screen.findByRole("button", { name: "Retry setup" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    await waitFor(() => expect(native.start).toHaveBeenCalledWith("setup", "friday", "Friday Night", expect.any(Function), local, expect.any(Object)));
    await waitFor(() => expect(getServerDisplayName(local, "friday")).toBe("Friday Night"));
    await persistDeviceState();
    cleanup();
    localStorage.clear();
    await hydrateDeviceState();
    expect(getServerDisplayName(local, "friday")).toBe("Friday Night");
    expect(getServerDisplayName({ transport: "ssh", nodeId: "west" }, "friday")).toBe("West Friday");
    expect(loadJobHistory()).toEqual([original]);
    expect(restored.status).toBe("failed");
  });

  it("recovers an installed instance's name without rewriting the failed operation", async () => {
    const original = recoveredJob();
    native.inspect.mockResolvedValue({ ...report, payloadStatus: "installed" });
    await check(original);
    await screen.findByRole("link", { name: "Check connection" });
    expect(getServerDisplayName(local, "friday")).toBe("Friday Night");
    expect(original.status).toBe("failed");
    expect(native.start).not.toHaveBeenCalled();
  });

  it.each(["Operator's Friday", "friday"])("preserves an existing operator label (%s)", async (existing) => {
    saveServerDisplayName(local, "friday", existing);
    saveServerDisplayName({ transport: "ssh", nodeId: "west" }, "friday", "West Friday");
    native.inspect.mockResolvedValue(report);
    await check(recoveredJob());
    await screen.findByRole("button", { name: "Retry setup" });
    expect(getServerDisplayName(local, "friday")).toBe(existing);
    expect(getServerDisplayName({ transport: "ssh", nodeId: "west" }, "friday")).toBe("West Friday");
  });

  it.each([
    { ...report, registration: "missing" },
    { ...report, registration: "unknown" },
    { ...report, serverId: "other" },
    { ...report, moduleId: "minecraft.vanilla" },
    { ...report, moduleId: null },
  ])("does not carry a name onto an unverified or different instance (%j)", async (inspected) => {
    native.inspect.mockResolvedValue(inspected);
    await check(recoveredJob());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Checking…" })).not.toBeInTheDocument());
    expect(localStorage.getItem("alphagsm.serverDisplayNames")).toBeNull();
  });

  it.each(["different-id", "different-machine"])("does not borrow a name from a different saved job (%s)", async (mismatch) => {
    const original = recoveredJob();
    native.inspect.mockResolvedValue(report);
    renderRecovery({ ...original, ...(mismatch === "different-id" ? { serverId: "saturday" } : { target: { transport: "ssh", nodeId: "west" } }) }, local);
    fireEvent.click(screen.getByRole("button", { name: "Check installation" }));
    await screen.findByRole("button", { name: "Retry setup" });
    expect(localStorage.getItem("alphagsm.serverDisplayNames")).toBeNull();
  });

  it("restores a verified local registration when the saved legacy job has no module expectation", async () => {
    native.inspect.mockResolvedValue(report);
    await check(recoveredJob(local, null));
    await screen.findByRole("button", { name: "Retry setup" });
    expect(getServerDisplayName(local, "friday")).toBe("Friday Night");
  });

  it("preserves a name chosen while the native check is pending", async () => {
    let inspected!: (value: typeof report) => void;
    native.inspect.mockImplementation(() => new Promise((resolve) => { inspected = resolve; }));
    await check(recoveredJob());
    saveServerDisplayName(local, "friday", "Updated Friday");
    await act(async () => inspected(report));
    expect(getServerDisplayName(local, "friday")).toBe("Updated Friday");
  });

  it("leaves names untouched when inspection fails", async () => {
    native.inspect.mockRejectedValue(new Error("Unavailable"));
    await check(recoveredJob());
    await screen.findByRole("alert");
    expect(localStorage.getItem("alphagsm.serverDisplayNames")).toBeNull();
  });

  it.each(["", "   ", "friday", "  friday  "])("does not persist a blank or ID-only name (%j)", async (name) => {
    native.inspect.mockResolvedValue(report);
    await check(recoveredJob(local, "factorio", name));
    await screen.findByRole("button", { name: "Retry setup" });
    expect(localStorage.getItem("alphagsm.serverDisplayNames")).toBeNull();
  });
});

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

it("offers a registered instance download independently of saved Activity history", async () => {
  const local = { transport: "local" } as const;
  native.inspect.mockResolvedValue({ ...report, operationStatus: "interrupted" });
  native.start.mockResolvedValue("new-download");
  render(<MemoryRouter><RegisteredServerDownload serverId="friday" moduleId="factorio" serverName="Friday night" /></MemoryRouter>);
  const download = await screen.findByRole("button", {name:"Download server files"});
  await waitFor(() => expect(download).toBeEnabled());
  fireEvent.click(download);
  await waitFor(() => expect(native.start).toHaveBeenCalledWith("setup","friday",expect.any(String),expect.any(Function),local,expect.objectContaining({runSetup:true})));
  expect(native.inspect).toHaveBeenCalledWith("friday","installation-check",0);
});

it("passes the missing-payload-only precondition into the native download operation", async () => {
  native.inspect.mockResolvedValue(report);
  native.start.mockImplementation(async (_command, _server, _name, invoke) => { await invoke("download-guard"); return "download-guard"; });
  render(<MemoryRouter><ActivityRecovery job={{...job,id:"installation-check",startedAt:0}} target={{transport:"local"}} serverId="friday" downloadOnly /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole("button", {name:"Download server files"})).toBeEnabled());
  fireEvent.click(screen.getByRole("button", {name:"Download server files"}));
  await waitFor(() => expect(native.setup).toHaveBeenCalledWith("download-guard","friday",undefined,undefined,true));
});
it("does not offer a deferred download over existing unverified files", async () => {
  native.inspect.mockResolvedValue({...report,payloadStatus:"unknown",message:"Existing files need review"});
  render(<MemoryRouter><ActivityRecovery job={{...job,id:"installation-check",startedAt:0}} target={{transport:"local"}} serverId="friday" downloadOnly /></MemoryRouter>);
  await screen.findByText("Existing files need review");
  expect(screen.queryByRole("button", {name:"Download server files"})).not.toBeInTheDocument();
  expect(native.start).not.toHaveBeenCalled();
});

it("does not render a download panel for a verified installed server", async () => {
 native.inspect.mockResolvedValue({...report,payloadStatus:"installed"});
 render(<MemoryRouter><RegisteredServerDownload serverId="friday" moduleId="factorio" /></MemoryRouter>);
 await waitFor(() => expect(native.inspect).toHaveBeenCalled());
 await waitFor(() => expect(screen.queryByRole("button",{name:"Checking…"})).not.toBeInTheDocument());
 expect(screen.queryByRole("region",{name:"Server installation"})).not.toBeInTheDocument();
 expect(screen.queryByRole("button",{name:"Download server files"})).not.toBeInTheDocument();
});


it.each(["local", "ssh"] as const)("keeps the original folder when Activity retries a %s installation", async (transport) => {
  const target: JobTarget = transport === "local" ? { transport } : { transport, nodeId: "west" };
  const original = finalizeJobRecord(createJobRecord("create", {
    serverId: "friday", target, install: { moduleId: "factorio", runSetup: true, installDirectory: "/original/friday" },
  }), 1);
  native.inspect.mockResolvedValue(report);
  native.sshList.mockResolvedValue([{ nodeId: "west", serverId: "friday" }]);
  native.start.mockImplementation(async (_command, _server, _name, launch) => { await launch("folder-retry"); return "folder-retry"; });
  render(<MemoryRouter><ActivityRecovery job={original} target={target} serverId="friday" /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: transport === "local" ? "Check installation" : "Check registration" }));
  const retry = await screen.findByRole("button", { name: "Retry setup" });
  await waitFor(() => expect(retry).toBeEnabled());
  fireEvent.click(retry);
  await waitFor(() => expect(native.start).toHaveBeenCalledWith("setup", "friday", "friday", expect.any(Function), target,
    { moduleId: "factorio", runSetup: true, installDirectory: "/original/friday" }));
  if (transport === "local") expect(native.setup).toHaveBeenCalledWith("folder-retry", "friday", undefined, undefined, undefined, "/original/friday");
  else expect(native.sshSetup).toHaveBeenCalledWith("folder-retry", "west", "friday", "/original/friday");
});
