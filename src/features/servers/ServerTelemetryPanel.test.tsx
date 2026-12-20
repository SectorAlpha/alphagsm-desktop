import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ServerTelemetryPanel } from "./ServerTelemetryPanel";
const { inspect } = vi.hoisted(() => ({ inspect: vi.fn() }));
vi.mock("./serverTelemetry", () => ({ inspectServerTelemetry: inspect }));
vi.mock("../../platform/runtime", () => ({ isTauriRuntime: () => true }));
afterEach(cleanup);
it("checks the selected SSH server automatically and displays zero players", async () => {
  inspect.mockResolvedValue({ state: "online", playerCount: 0, maxPlayers: 8, map: "c1m1_hotel", checkedAt: Date.now(), error: null });
  render(<ServerTelemetryPanel target={{ id: "selected-server", source: { transport: "ssh", nodeId: "sasha" } }} />);
  expect(await screen.findByText("Online")).toBeInTheDocument();
  expect(inspect).toHaveBeenCalledWith({ id: "selected-server", source: { transport: "ssh", nodeId: "sasha" } });
  expect(screen.getByText("0 / 8 players")).toBeInTheDocument();
  expect(screen.getByText("c1m1_hotel")).toBeInTheDocument();
});
it("keeps runtime state separate when the game does not answer", async () => {
  inspect.mockResolvedValue({ state: "unavailable", runtimeRunning: true, playerCount: null, maxPlayers: null, map: null, checkedAt: Date.now(), error: "Game details could not be queried." });
  render(<ServerTelemetryPanel target={{ id: "missing-query", source: { transport: "local" } }} />);
  expect(await screen.findByText("Unavailable")).toBeInTheDocument();
  expect(screen.getByText("Runtime running")).toBeInTheDocument();
  expect(screen.queryByText("0 players")).not.toBeInTheDocument();
});
