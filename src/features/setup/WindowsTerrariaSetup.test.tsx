import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJobRecord, type JobRecord } from "../jobs/jobStore";
import { WindowsTerrariaSetup } from "./WindowsTerrariaSetup";
import { windowsSupportMissing, windowsSupportReady, windowsSupportNotRequired } from "./windowsTerrariaTestFixtures";

const native = vi.hoisted(() => ({ inspect: vi.fn(), install: vi.fn(), start: vi.fn(), jobs: [] as JobRecord[] }));
vi.mock("./windowsTerrariaApi", () => ({ inspectWindowsTerrariaSetup: native.inspect, installWindowsTerrariaPrerequisite: native.install }));
vi.mock("../jobs/useJobStream", () => ({ useJobStream: () => ({ startJob: native.start }), useSharedJobs: () => ({ jobs: native.jobs }) }));
const missing = windowsSupportMissing;
const job = (status: JobRecord["status"], id="support-job") => ({ ...createJobRecord("install-prerequisite", {serverName:"Terraria Windows support",target:{transport:"local"}}), id,status });

beforeEach(() => {
  native.inspect.mockReset(); native.install.mockReset(); native.start.mockReset(); native.jobs = [];
  native.inspect.mockResolvedValue(missing); native.install.mockResolvedValue("support-job");
  native.start.mockImplementation(async (_command, _server, _name, invoke) => { await invoke("support-job"); return "support-job"; });
});
afterEach(cleanup);

describe("Terraria Windows support", () => {
  it("keeps the initial check generic until Windows applicability is known", () => {
    native.inspect.mockReturnValue(new Promise(()=>undefined));
    const ready=vi.fn();
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    expect(screen.getByText("Checking server requirements…")).toBeInTheDocument();
    expect(screen.queryByRole("heading",{name:"Terraria’s Windows support"})).not.toBeInTheDocument();
    expect(screen.queryByText(/Install this support package once/)).not.toBeInTheDocument();
    expect(ready).toHaveBeenLastCalledWith(false);
  });

  it("requires the authoritative Windows restart instead of offering another installer", async () => {
    native.inspect.mockResolvedValue({...missing,status:"restart-required",canInstall:false,message:"Restart Windows, reopen AlphaGSM Desktop, then check support again."});
    const ready=vi.fn();
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    expect(await screen.findByText(/Restart Windows, reopen AlphaGSM Desktop/)).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"})).not.toBeInTheDocument();
    expect(ready).toHaveBeenLastCalledWith(false);
  });

  it("requires an explicit click and explains Microsoft license, permission and restart before tracked setup", async () => {
    const ready = vi.fn();
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    const install = await screen.findByRole("button", { name: "Install Microsoft Visual C++ 2010 SP1 (x86)" });
    expect(native.install).not.toHaveBeenCalled();
    expect(screen.getByText(/license terms/i)).toHaveTextContent(/Windows.*permission/i);
    expect(screen.getByText(/restart/i)).toBeInTheDocument();
    expect(screen.getByRole("link", {name:"Microsoft installation information"})).toHaveAttribute("href", missing.officialUrl);
    expect(ready).toHaveBeenLastCalledWith(false);
    fireEvent.click(install);
    await waitFor(() => expect(native.install).toHaveBeenCalledWith("support-job", "vc2010-sp1-x86"));
    expect(native.start).toHaveBeenCalledWith("install-prerequisite", null, "Terraria Windows support", expect.any(Function), {transport:"local"});
  });

  it("waits for the tracked installer and an authoritative ready recheck before unlocking", async () => {
    const ready = vi.fn();
    const view=render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    fireEvent.click(await screen.findByRole("button", {name:"Install Microsoft Visual C++ 2010 SP1 (x86)"}));
    await waitFor(() => expect(native.install).toHaveBeenCalled());
    native.jobs=[job("running")];
    view.rerender(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    expect(screen.getByRole("button", {name:/Installing Windows support/})).toBeDisabled();
    expect(ready).toHaveBeenLastCalledWith(false);
    native.inspect.mockResolvedValue(windowsSupportReady);
    native.jobs=[job("completed")];
    view.rerender(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    expect(screen.getByText(/Windows support is ready/i)).toBeInTheDocument();
  });

  it("keeps inspection failures private and offers a recheck", async () => {
    native.inspect.mockRejectedValueOnce(new Error("private-native-marker"));
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn’t check/i);
    expect(screen.queryByText(/private-native-marker/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name:"Check support & continue"}));
    expect(await screen.findByRole("button", {name:"Install Microsoft Visual C++ 2010 SP1 (x86)"})).toBeEnabled();
  });

  it("keeps a failed launch actionable without echoing native diagnostics", async () => {
    native.start.mockRejectedValueOnce(new Error("private-installer-marker"));
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" />);
    fireEvent.click(await screen.findByRole("button", {name:"Install Microsoft Visual C++ 2010 SP1 (x86)"}));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn’t start/i);
    expect(screen.queryByText(/private-installer-marker/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", {name:"Install Microsoft Visual C++ 2010 SP1 (x86)"})).toBeEnabled();
  });

  it("explains unavailable support without offering an unusable installer", async () => {
    native.inspect.mockResolvedValue({...missing,status:"unavailable",canInstall:false,message:"This Windows environment is unavailable for guided installation."});
    const ready=vi.fn();
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/unavailable/i);
    expect(screen.queryByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"})).not.toBeInTheDocument();
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("button",{name:"Check support & continue"})).toBeEnabled();
  });

  it.each(missing.requirements)("launches the approved repair for an unverified $id package", async (selected) => {
    const selectedIndex=missing.requirements.findIndex((requirement)=>requirement.id===selected.id);
    native.inspect.mockResolvedValue({...missing,status:"unavailable",canInstall:true,name:selected.name,
      requirements:missing.requirements.map((requirement,index)=>({...requirement,
        status:index<selectedIndex ? "ready" : index===selectedIndex ? "unavailable" : requirement.status}))});
    const ready=vi.fn();
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    const repair=await screen.findByRole("button",{name:`Install ${selected.name}`});
    expect(repair).toBeEnabled();
    expect(native.install).not.toHaveBeenCalled();
    fireEvent.click(repair);
    await waitFor(()=>expect(native.install).toHaveBeenCalledWith("support-job",selected.id));
    expect(ready).toHaveBeenLastCalledWith(false);
  });

  it("does not require Windows setup for Linux or Docker hosting", async () => {
    native.inspect.mockResolvedValue(windowsSupportNotRequired);
    const ready=vi.fn();
    const view=render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
    expect(view.container).toBeEmptyDOMElement();
    expect(native.install).not.toHaveBeenCalled();
  });

  it("reuses an existing tracked installation instead of offering another installer", async () => {
    native.jobs=[job("running")];
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" />);
    expect(await screen.findByRole("button",{name:/Installing Windows support/})).toBeDisabled();
    expect(screen.getByRole("list",{name:"Job timeline"})).toBeInTheDocument();
    expect(native.install).not.toHaveBeenCalled();
  });

  it("keeps Start blocked after installer completion while support remains missing", async () => {
    native.jobs=[job("completed")];
    const ready=vi.fn();
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    expect(await screen.findByText(/installer has finished/i)).toHaveTextContent(/still needs attention/i);
    expect(ready).toHaveBeenLastCalledWith(false);
  });

  it("ignores a previous game inspection that resolves after changing the target module", async () => {
    let resolveFirst!: (value: unknown) => void;
    native.inspect.mockImplementationOnce(()=>new Promise((resolve)=>{resolveFirst=resolve;}));
    const ready=vi.fn();
    const view=render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    view.rerender(<WindowsTerrariaSetup moduleId="terraria" onReady={ready} />);
    await screen.findByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"});
    await act(async()=>resolveFirst(windowsSupportReady));
    expect(ready).toHaveBeenLastCalledWith(false);
  });

  it.each(["empty", "omitted", "duplicate", "unknown"])("rejects an aggregate-ready report with an %s requirement set", async (shape) => {
    const complete=windowsSupportReady.requirements;
    const requirements=shape==="empty" ? [] : shape==="omitted" ? complete.slice(0,2)
      : shape==="duplicate" ? [complete[0],complete[1],complete[1]]
      : [complete[0],complete[1],{...complete[2],id:"unknown-package"}];
    native.inspect.mockResolvedValue({...windowsSupportReady,requirements});
    const ready=vi.fn();
    render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn’t check/i);
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(native.install).not.toHaveBeenCalled();
  });

  it("requires separate consent for VC, DirectX and XNA before all checks become ready", async () => {
    let operation=0;
    native.start.mockImplementation(async (_command,_server,_name,invoke)=>{
      const id=`support-${++operation}`; await invoke(id); return id;
    });
    const ready=vi.fn();
    const view=render(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    fireEvent.click(await screen.findByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"}));
    await waitFor(()=>expect(native.install).toHaveBeenCalledWith("support-1","vc2010-sp1-x86"));
    const directx=missing.requirements[1];
    const xna=missing.requirements[2];
    native.inspect.mockResolvedValue({...missing,name:directx.name,requirements:[{...missing.requirements[0],status:"ready"},directx,xna]});
    native.jobs=[job("completed","support-1")];
    view.rerender(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    const next=await screen.findByRole("button",{name:"Install DirectX June 2010 (x86)"});
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(native.install).toHaveBeenCalledTimes(1);
    fireEvent.click(next);
    await waitFor(()=>expect(native.install).toHaveBeenLastCalledWith("support-2","directx-june2010-x86"));
    native.inspect.mockResolvedValue({...missing,name:xna.name,requirements:[{...missing.requirements[0],status:"ready"},{...directx,status:"ready"},xna]});
    native.jobs=[job("completed","support-2")];
    view.rerender(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    const finalPackage=await screen.findByRole("button",{name:"Install Microsoft XNA Framework 4.0 Refresh (x86)"});
    expect(ready).toHaveBeenLastCalledWith(false);
    expect(native.install).toHaveBeenCalledTimes(2);
    fireEvent.click(finalPackage);
    await waitFor(()=>expect(native.install).toHaveBeenLastCalledWith("support-3","xna-framework40-x86"));
    native.inspect.mockResolvedValue(windowsSupportReady);
    native.jobs=[job("completed","support-3")];
    view.rerender(<WindowsTerrariaSetup moduleId="terraria.vanilla" onReady={ready} />);
    await waitFor(()=>expect(ready).toHaveBeenLastCalledWith(true));
  });
});
