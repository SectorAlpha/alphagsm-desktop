import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServerJoinPanel } from "./ServerJoinPanel";

afterEach(cleanup);
const check = vi.fn().mockResolvedValue(undefined);
describe("ServerJoinPanel", () => {
  it("keeps start requested distinct from verified running", () => {
    render(<ServerJoinPanel report={null} startRequested onCheck={check} />);
    expect(screen.getByText(/Start requested/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy connection address" })).not.toBeInTheDocument();
  });
  it("copies the observed mapped game endpoint, without claiming public reachability", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<ServerJoinPanel report={{ serverId: "tf2", runtimeStatus: "running", localAddress: "127.0.0.1:27016", message: "Runtime verified", externallyVerified: false }} moduleId="tf2" onCheck={check} />);
    expect(screen.getByText("Server running")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy connection address" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("127.0.0.1:27016"));
    expect(screen.getByText(/Public reachability has not been verified/)).toBeInTheDocument();
    expect(screen.getByText(/connect 127.0.0.1:27016/)).toBeInTheDocument();
  });
  it("offers a connection check when running has no known game endpoint", () => {
    render(<ServerJoinPanel report={{ serverId: "tf2", runtimeStatus: "running", localAddress: null, message: "Game endpoint unknown", externallyVerified: false }} onCheck={check} />);
    expect(screen.getByText("Server running")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy connection address" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check connection" })).toBeEnabled();
  });
  it("never shows an address for a stopped runtime", () => {
    render(<ServerJoinPanel report={{ serverId: "tf2", runtimeStatus: "stopped", localAddress: "127.0.0.1:27015", message: "Stopped", externallyVerified: false }} onCheck={check} />);
    expect(screen.queryByText("127.0.0.1:27015")).not.toBeInTheDocument();
    expect(screen.getByText("Server stopped")).toBeInTheDocument();
  });
});
