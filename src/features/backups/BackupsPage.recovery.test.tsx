import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ list: vi.fn(), start: vi.fn(), state: { job: null, isRunning: false, error: null } }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
vi.mock("../local/api", () => ({ listLocalServerBackupArchives: native.list }));
vi.mock("../local/useLocalEnvironment", () => ({ useLocalEnvironment: () => ({ status: "ready", environment: { supported: true, alphagsmInstalled: true, servers: [{id:"friday"},{id:"saturday"}] } }) }));
vi.mock("../demo/scenarios", () => ({ useScreenshotScenario: () => null }));
vi.mock("../jobs/useJobStream", () => ({ useJobStream: () => ({ state:native.state, startServerJob:native.start }) }));
import { BackupsPage } from "./BackupsPage";
afterEach(cleanup);
beforeEach(() => { native.list.mockReset().mockResolvedValue(["world 2026-12-13.tar.gz"]); native.start.mockReset().mockResolvedValue("restore-job"); });
function open() { render(<MemoryRouter><BackupsPage /></MemoryRouter>); }
it("confirms the exact server and archive before invoking restore and returns focus on cancel", async () => {
 open();
 const selection = await screen.findByRole("combobox", {name:"Backup archive"});
 fireEvent.change(selection, {target:{value:"world 2026-12-13.tar.gz"}});
 const restore = screen.getByRole("button", {name:"Run Restore"});
 fireEvent.click(restore);
 const dialog = screen.getByRole("dialog", {name:"Restore friday"});
 expect(dialog).toHaveTextContent("world 2026-12-13.tar.gz");
 expect(dialog).toHaveTextContent(/stop/i);
 expect(native.start).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole("button", {name:"Cancel"}));
 expect(restore).toHaveFocus();
 fireEvent.click(restore);
 fireEvent.click(screen.getByRole("button", {name:"Confirm restore"}));
 await waitFor(() => expect(native.start).toHaveBeenCalledWith("friday","restore","friday", "world 2026-12-13.tar.gz"));
});
it("clears archive selection when the server changes and disables an empty list", async () => {
 open();
 fireEvent.change(await screen.findByRole("combobox", {name:"Backup archive"}), {target:{value:"world 2026-12-13.tar.gz"}});
 native.list.mockResolvedValue([]);
 fireEvent.change(screen.getByRole("combobox", {name:"Server"}), {target:{value:"saturday"}});
 await screen.findByText(/No backup archives/i);
 expect(screen.getByRole("button", {name:"Run Restore"})).toBeDisabled();
 expect(native.start).not.toHaveBeenCalled();
});
it("announces archive listing failures without starting a restore", async () => {
 native.list.mockRejectedValue(new Error("Backup folder unavailable")); open();
 expect(await screen.findByRole("alert")).toHaveTextContent("Backup folder unavailable");
 expect(screen.getByRole("button", {name:"Run Restore"})).toBeDisabled();
});
it("closes confirmation when its server changes and never reuses the prior archive", async () => {
 open();
 fireEvent.change(await screen.findByRole("combobox", {name:"Backup archive"}), {target:{value:"world 2026-12-13.tar.gz"}});
 fireEvent.click(screen.getByRole("button", {name:"Run Restore"}));
 fireEvent.change(screen.getByRole("combobox", {name:"Server"}), {target:{value:"saturday"}});
 await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
 expect(screen.getByRole("button", {name:"Run Restore"})).toBeDisabled();
 expect(native.start).not.toHaveBeenCalled();
});
it("waits for its archive listing to release the native operation lock before backup", async () => {
 let finishListing: (archives: string[]) => void = () => {};
 native.list.mockImplementation(() => new Promise<string[]>((resolve) => { finishListing = resolve; }));
 open();
 await waitFor(() => expect(native.list).toHaveBeenCalledWith("friday"));
 expect(screen.getByRole("button", {name:"Run Backup"})).toBeDisabled();
 fireEvent.click(screen.getByRole("button", {name:"Run Backup"}));
 expect(native.start).not.toHaveBeenCalled();
 finishListing([]);
 await waitFor(() => expect(screen.getByRole("button", {name:"Run Backup"})).toBeEnabled());
});
