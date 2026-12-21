import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InstallationFolderSettings } from "./InstallationFolderSettings";

const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), choose: vi.fn() }));
vi.mock("./installationFolders", async (original) => ({ ...await original<typeof import("./installationFolders")>(), getInstallationFolder: api.get, saveInstallationFolder: api.save, chooseInstallationFolder: api.choose }));
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ folder: "/home/player/AlphaGSM/servers" });
  api.save.mockImplementation(async (_node: string | null, folder: string) => ({ folder }));
  api.choose.mockResolvedValue(null);
});
function view(props: Partial<React.ComponentProps<typeof InstallationFolderSettings>> = {}) {
  const onChange = vi.fn();
  return { ...render(<InstallationFolderSettings nodeId={null} serverId="friday-night" enabled disabled={false} onChange={onChange} {...props} />), onChange };
}

describe("installation folders", () => {
  it("emits the effective default folder again when the server ID changes", async () => {
    const onChange = vi.fn();
    const page = view({ onChange });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ effectiveDirectory: "/home/player/AlphaGSM/servers/friday-night" })));
    page.rerender(<InstallationFolderSettings nodeId={null} serverId="saturday-night" enabled disabled={false} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ effectiveDirectory: "/home/player/AlphaGSM/servers/saturday-night" })));
  });
  it("previews the machine default plus server ID without requesting an override", async () => {
    const { onChange } = view();
    expect(await screen.findByLabelText("Selected installation folder")).toHaveTextContent("/home/player/AlphaGSM/servers/friday-night");
    expect(api.get).toHaveBeenCalledWith(null);
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ ready: true })));
    expect(screen.getByText(/Existing servers stay where they are/)).toBeInTheDocument();
  });
  it("saves the local default and uses the chosen folder only after saving", async () => {
    const { onChange } = view();
    await screen.findByLabelText("Selected installation folder");
    api.choose.mockResolvedValue("/mnt/games");
    fireEvent.click(screen.getByRole("button", { name: "Browse default folder" }));
    await waitFor(() => expect(screen.getByLabelText("Default folder for new servers")).toHaveValue("/mnt/games"));
    expect(api.choose).toHaveBeenCalledWith("/home/player/AlphaGSM/servers");
    expect(onChange).toHaveBeenLastCalledWith({ ready: false });
    fireEvent.click(screen.getByRole("button", { name: "Save default folder" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith(null, "/mnt/games"));
    await waitFor(() => expect(screen.getByLabelText("Selected installation folder")).toHaveTextContent("/mnt/games/friday-night"));
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ ready: true }));
  });
  it("uses an exact one-server override and blocks empty or relative paths", async () => {
    const { onChange } = view();
    await screen.findByLabelText("Selected installation folder");
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a different folder for this server" }));
    fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: "relative/path" } });
    expect(onChange).toHaveBeenLastCalledWith({ ready: false });
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a full folder path");
    fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: "/srv/friday" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ ready: true, installDirectory: "/srv/friday" }));
    expect(screen.getByLabelText("Selected installation folder")).toHaveTextContent(/^\/srv\/friday$/);
    expect(api.save).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith({ ready: false });
  });
  it("edits remote paths for the selected machine without offering a local browser", async () => {
    view({ nodeId: "west" });
    await screen.findByLabelText("Selected installation folder");
    expect(api.get).toHaveBeenCalledWith("west");
    expect(screen.queryByRole("button", { name: /Browse/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Default folder for new servers"), { target: { value: "/srv/servers" } });
    fireEvent.click(screen.getByRole("button", { name: "Save default folder" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith("west", "/srv/servers"));
    expect(api.choose).not.toHaveBeenCalled();
  });
  it("retains edits and blocks installation after preference save failure", async () => {
    api.save.mockRejectedValueOnce(new Error("Folder could not be saved."));
    const { onChange } = view();
    await screen.findByLabelText("Selected installation folder");
    fireEvent.change(screen.getByLabelText("Default folder for new servers"), { target: { value: "/srv/games" } });
    fireEvent.click(screen.getByRole("button", { name: "Save default folder" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Folder could not be saved.");
    expect(screen.getByLabelText("Default folder for new servers")).toHaveValue("/srv/games");
    expect(onChange).toHaveBeenLastCalledWith({ ready: false });
  });
  it("ignores a machine's late response after switching destinations", async () => {
    let finish!: (value: { folder: string }) => void;
    api.get.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce({ folder: "/east/games" });
    const onChange = vi.fn();
    const page = view({ nodeId: "west", onChange });
    page.rerender(<InstallationFolderSettings nodeId="east" serverId="friday-night" enabled disabled={false} onChange={onChange} />);
    await waitFor(() => expect(screen.getByLabelText("Selected installation folder")).toHaveTextContent("/east/games/friday-night"));
    await act(async () => finish({ folder: "/west/games" }));
    expect(screen.getByLabelText("Selected installation folder")).toHaveTextContent("/east/games/friday-night");
  });
  it("shows the explicit game folder in preference to the generic default", async () => {
    const { onChange } = view({ explicitDirectory: "/game-required/folder" });
    expect(await screen.findByLabelText("Selected installation folder")).toHaveTextContent(/^\/game-required\/folder$/);
    expect(screen.queryByRole("checkbox", { name: /Use a different folder/ })).not.toBeInTheDocument();
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ ready: true })));
  });
  it("blocks installation when the default cannot be read and supports retry", async () => {
    api.get.mockRejectedValueOnce(new Error("Machine folder unavailable."));
    const { onChange } = view();
    expect(await screen.findByRole("alert")).toHaveTextContent("Machine folder unavailable.");
    expect(onChange).toHaveBeenLastCalledWith({ ready: false });
    fireEvent.click(screen.getByRole("button", { name: "Retry folder settings" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ ready: true })));
  });
  it("keeps a Windows default's separators in the final path", async () => {
    api.get.mockResolvedValue({ folder: "D:\\Game servers\\" });
    view();
    expect(await screen.findByLabelText("Selected installation folder")).toHaveTextContent("D:\\Game servers\\friday-night");
  });
  it("rejects Windows and home shorthand paths on a remote machine", async () => {
    const { onChange } = view({ nodeId: "west" });
    await screen.findByLabelText("Selected installation folder");
    fireEvent.click(screen.getByRole("checkbox", { name: /Use a different folder/ }));
    for (const folder of ["~/games", "C:\\Games", "/srv/../games", "/srv/bad\u0001folder"]) {
      fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: folder } });
      expect(onChange).toHaveBeenLastCalledWith({ ready: false });
    }
  });
  it("allows a default filesystem root but refuses an exact server override at that root", async () => {
    api.get.mockResolvedValue({ folder: "/" });
    const { onChange } = view();
    expect(await screen.findByLabelText("Selected installation folder")).toHaveTextContent(/^\/friday-night$/);
    fireEvent.click(screen.getByRole("checkbox", { name: /Use a different folder/ }));
    fireEvent.change(screen.getByLabelText("Server installation folder"), { target: { value: "/" } });
    expect(onChange).toHaveBeenLastCalledWith({ ready: false });
  });
});
