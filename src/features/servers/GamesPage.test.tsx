import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GamesPage } from "./GamesPage";
import { ServerCreatePage } from "./ServerCreatePage";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
afterEach(() => { cleanup(); invoke.mockClear(); });

function open(path: string) {
  render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/games" element={<GamesPage />} />
    <Route path="/servers/create" element={<ServerCreatePage />} />
  </Routes></MemoryRouter>);
}

describe("Browse Games", () => {
  it("lets operators change ordering without losing their game search or machine", async () => {
    open("/games?scenario=ssh-fleet&target=ssh&nodeId=ssh-west&q=fortress");
    const game = await screen.findByRole("link", { name: /Team Fortress 2/i });
    const before = game.getAttribute("href");
    const sort = screen.getByRole("combobox", { name: "Sort games" });
    expect(sort).toHaveValue("popular");
    fireEvent.change(sort, { target: { value: "name" } });
    expect(sort).toHaveValue("name");
    expect(screen.getByRole("searchbox", { name: "Search games" })).toHaveValue("fortress");
    expect(screen.getByRole("link", { name: /Team Fortress 2/i })).toHaveAttribute("href", before);
    expect(screen.getByLabelText("Where to install")).toHaveValue("ssh:ssh-west");
  });
  it("explains Terraria’s Windows support requirement in the browse-only installation details", async () => {
    open("/servers/create?module=terraria.vanilla");
    expect(await screen.findByRole("heading",{name:"Terraria on Windows"})).toBeInTheDocument();
    expect(screen.getByText(/Microsoft Visual C\+\+ 2010 SP1 \(x86\)/)).toBeInTheDocument();
    expect(screen.getByText(/Microsoft XNA Framework 4\.0 Refresh/)).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });
  it("lets browser visitors search and inspect games without connecting to a machine", async () => {
    open("/games");
    expect(screen.getByRole("heading", { name: "Browse games" })).toBeVisible();
    expect(screen.getByText(/browse.only/i)).toBeVisible();
    fireEvent.change(screen.getByRole("searchbox", { name: /search games/i }), { target: { value: "fortress" } });
    expect(screen.queryByRole("link", { name: /Minecraft/ })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Team Fortress 2" }));
    expect(await screen.findByRole("heading", { name: "Team Fortress 2" })).toBeVisible();
    expect(screen.getByText(/desktop app/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: /download.*set up/i })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("lands on the requested title when opened from the Library shelf", () => {
    open("/games?q=Counter-Strike");
    expect(screen.getByRole("searchbox", { name: "Search games" })).toHaveValue("Counter-Strike");
    expect(screen.getByRole("link", { name: "Counter-Strike 2" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Team Fortress 2" })).not.toBeInTheDocument();
  });

  it("guides a new operator through setup when the local runtime is missing", async () => {
    open("/games?scenario=local-missing-install");
    expect(await screen.findByRole("link", { name: "Set up this computer" })).toHaveAttribute("href", "/setup?scenario=local-missing-install");
    expect(screen.getByRole("link", { name: "Team Fortress 2" })).toHaveAttribute("href", "/setup?scenario=local-missing-install&game=teamfortress2");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("opens the exact playable module and machine from the fixture catalog", async () => {
    open("/games?scenario=ssh-fleet&target=ssh&nodeId=ssh-west");
    const game = await screen.findByRole("link", { name: /Team Fortress 2/i });
    const url = new URL(game.getAttribute("href")!, "http://localhost");
    expect(Object.fromEntries(url.searchParams)).toEqual({ module: "tf2", target: "ssh", nodeId: "ssh-west", scenario: "ssh-fleet" });
    fireEvent.click(game);
    expect(await screen.findByRole("heading", { name: /Team Fortress 2/i })).toBeVisible();
    expect(screen.getByLabelText("Where to install")).toHaveValue("ssh:ssh-west");
    expect(screen.getByLabelText("Instance ID")).toHaveValue("tf2");
    expect(screen.getByRole("button", { name: "Download & set up" })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
