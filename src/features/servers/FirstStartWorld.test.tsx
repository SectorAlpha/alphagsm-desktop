import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createJobRecord, type JobRecord } from "../jobs/jobStore";
import { FirstStartWorld } from "./FirstStartWorld";
import { inspectLocalFirstStart, startLocalWorld } from "./firstStartApi";
import { inspectWindowsTerrariaSetup } from "../setup/windowsTerrariaApi";
import { windowsSupportMissing, windowsSupportReady, windowsSupportNotRequired } from "../setup/windowsTerrariaTestFixtures";

vi.mock("./firstStartApi", () => ({ inspectLocalFirstStart: vi.fn(), startLocalWorld: vi.fn() }));
vi.mock("../setup/windowsTerrariaApi", () => ({ inspectWindowsTerrariaSetup: vi.fn(), installWindowsTerrariaPrerequisite: vi.fn() }));
const startJob = vi.fn();
const streamState = { isRunning: false, job: null as JobRecord | null, error: null };
vi.mock("../jobs/useJobStream", () => ({ useJobStream: () => ({ startJob, state: streamState }), useSharedJobs: () => ({ jobs: [] }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); streamState.job=null;streamState.isRunning=false; });

it("offers explicit first-world creation and tracks it on the local server", async () => {
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({ serverId: "terraria-one", canCreateWorld: true, worldState: "missing", worldName: "Friday", worldSize: 2, message: "This server needs a world." });
  startJob.mockImplementation(async (_command, _id, _name, invoke) => { await invoke("job1"); return "job1"; });
  vi.mocked(startLocalWorld).mockResolvedValue("job1");
  const onStarted = vi.fn();
  const view = render(<FirstStartWorld serverId="terraria-one" serverName="Friday world" onStarted={onStarted} />);
  fireEvent.click(await screen.findByRole("button", { name: "Set up world" }));
  fireEvent.change(screen.getByRole("textbox", { name: "World name" }), {target:{value:"Friday adventures"}});
  fireEvent.change(screen.getByRole("combobox", { name: "World size" }), {target:{value:"1"}});
  fireEvent.click(screen.getByRole("button", { name: "Review world" }));
  expect(screen.getByText("Friday adventures")).toBeInTheDocument();
  expect(screen.getByText(/Difficulty and seed use/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Create world & start" }));
  await waitFor(() => expect(startLocalWorld).toHaveBeenCalledWith("job1", "terraria-one", {worldName:"Friday adventures",worldSize:1}));
  expect(startJob).toHaveBeenCalledWith("start", "terraria-one", "Friday world", expect.any(Function), { transport: "local" });
  expect(onStarted).not.toHaveBeenCalled();
  streamState.job = { ...createJobRecord("start", {serverId:"terraria-one",target:{transport:"local"}}), id:"job1",status:"completed" };
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({ serverId:"terraria-one",canCreateWorld:false,worldState:"present",message:"Existing world" });
  view.rerender(<FirstStartWorld serverId="terraria-one" serverName="Friday world" onStarted={onStarted} />);
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", {name:"Continue to joining"}));
  expect(screen.getByRole("button", {name:"Start"})).toBeEnabled();
});

it("keeps existing worlds on the ordinary start path", async () => {
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({ serverId: "terraria-one", canCreateWorld: false, worldState: "present", message: "Use Start to open this world." });
  render(<FirstStartWorld serverId="terraria-one" onStarted={vi.fn()} />);
  await waitFor(() => expect(inspectLocalFirstStart).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: "Create world & start" })).not.toBeInTheDocument();
});

it("submits once and ignores the old target's completion after changing server", async () => {
  vi.mocked(inspectLocalFirstStart).mockImplementation(async (id) => ({ serverId: id, canCreateWorld: true, worldState: "missing", worldName: "Friday", worldSize: 2, message: "First world" }));
  let finish!: (value: string) => void;
  startJob.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
  const onStarted = vi.fn();
  const view = render(<FirstStartWorld serverId="first" onStarted={onStarted} />);
  fireEvent.click(await screen.findByRole("button", { name: "Set up world" }));
  fireEvent.click(screen.getByRole("button", { name: "Review world" }));
  const button = screen.getByRole("button", { name: "Create world & start" });
  fireEvent.click(button); fireEvent.click(button);
  expect(startJob).toHaveBeenCalledTimes(1);
  view.rerender(<FirstStartWorld serverId="second" onStarted={onStarted} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Set up world" })).toBeEnabled());
  await act(async () => finish("job-first"));
  expect(onStarted).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Set up world" })).toBeEnabled();
});

it("finishes the world check when the operator keeps browsing", async () => {
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({ serverId:"friday", canCreateWorld:true, worldState:"missing", worldName:"Friday",worldSize:1,message:"First world" });
  vi.mocked(startLocalWorld).mockResolvedValue("world-job");
  startJob.mockImplementation(async (_command, _id, _name, invoke) => {
    await invoke("world-job");
    streamState.job = { ...createJobRecord("start", {serverId:"friday",target:{transport:"local"}}),id:"world-job" };
    streamState.isRunning = true;
    return "world-job";
  });
  const onStarted=vi.fn();
  const view=render(<FirstStartWorld serverId="friday" onStarted={onStarted} />);
  fireEvent.click(await screen.findByRole("button",{name:"Set up world"}));
  fireEvent.click(screen.getByRole("button",{name:"Review world"}));
  fireEvent.click(screen.getByRole("button",{name:"Create world & start"}));
  await waitFor(()=>expect(startLocalWorld).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button",{name:"Keep browsing"}));
  expect(onStarted).not.toHaveBeenCalled();
  streamState.job={...streamState.job!,status:"completed"};
  streamState.isRunning=false;
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({serverId:"friday",canCreateWorld:false,worldState:"present",message:"Use Start"});
  view.rerender(<FirstStartWorld serverId="friday" onStarted={onStarted} />);
  await waitFor(()=>expect(onStarted).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button",{name:"Start"})).toBeEnabled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("explains an existing legacy world and prevents creating a replacement", async () => {
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({serverId:"friday",canCreateWorld:false,worldState:"unknown",legacyWorldDetected:true,message:"An existing world was found beside the game executable. Its location needs review."});
  const onStart=vi.fn();
  render(<FirstStartWorld serverId="friday" onStarted={vi.fn()} onStart={onStart} />);
  expect(await screen.findByText(/existing world was found beside/)).toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Start"})).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"Start"}));
  expect(onStart).not.toHaveBeenCalled();
  expect(startJob).not.toHaveBeenCalled();
});

const missingWindowsSupport = windowsSupportMissing;

it("requires checked Windows support before opening first-world creation", async () => {
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({serverId:"friday",moduleId:"terraria.vanilla",canCreateWorld:true,worldState:"missing",worldName:"Friday",message:"Create a world"});
  vi.mocked(inspectWindowsTerrariaSetup).mockResolvedValue(missingWindowsSupport);
  render(<FirstStartWorld serverId="friday" onStarted={vi.fn()} />);
  await screen.findByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"});
  expect(screen.getByRole("button",{name:"Set up world"})).toBeDisabled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  vi.mocked(inspectWindowsTerrariaSetup).mockResolvedValue(windowsSupportReady);
  fireEvent.click(screen.getByRole("button",{name:"Check support & continue"}));
  await waitFor(()=>expect(screen.getByRole("button",{name:"Set up world"})).toBeEnabled());
  fireEvent.click(screen.getByRole("button",{name:"Set up world"}));
  expect(screen.getByRole("heading",{name:"Create your world"})).toBeInTheDocument();
});

it("guides Windows support for saved worlds before ordinary Start", async () => {
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({serverId:"friday",moduleId:"terraria.vanilla",canCreateWorld:false,worldState:"present",message:"Use Start"});
  vi.mocked(inspectWindowsTerrariaSetup).mockResolvedValue(missingWindowsSupport);
  const onStart=vi.fn();
  render(<FirstStartWorld serverId="friday" onStarted={vi.fn()} onStart={onStart} />);
  await screen.findByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"});
  expect(screen.getByRole("button",{name:"Start"})).toBeDisabled();
  vi.mocked(inspectWindowsTerrariaSetup).mockResolvedValue(windowsSupportReady);
  fireEvent.click(screen.getByRole("button",{name:"Check support & continue"}));
  await waitFor(()=>expect(screen.getByRole("button",{name:"Start"})).toBeEnabled());
  fireEvent.click(screen.getByRole("button",{name:"Start"}));
  expect(onStart).toHaveBeenCalledTimes(1);
});

it("keeps Linux Terraria first-world creation available without a Windows installer", async () => {
  vi.mocked(inspectLocalFirstStart).mockResolvedValue({serverId:"friday",moduleId:"terraria.vanilla",canCreateWorld:true,worldState:"missing",message:"Create a world"});
  vi.mocked(inspectWindowsTerrariaSetup).mockResolvedValue(windowsSupportNotRequired);
  render(<FirstStartWorld serverId="friday" onStarted={vi.fn()} />);
  await waitFor(()=>expect(screen.getByRole("button",{name:"Set up world"})).toBeEnabled());
  expect(screen.queryByRole("button",{name:"Install Microsoft Visual C++ 2010 SP1 (x86)"})).not.toBeInTheDocument();
});
