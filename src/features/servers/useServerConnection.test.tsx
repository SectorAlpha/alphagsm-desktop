import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useServerConnection } from "./useServerConnection";
import type { ServerConnectionReport } from "./serverConnection";
const inspect = vi.hoisted(() => vi.fn());
vi.mock("./serverConnection", () => ({ inspectLocalServerConnection: inspect }));
afterEach(cleanup);
function Harness({ identity, serverId }: { identity: string; serverId: string }) {
  const state = useServerConnection(identity, serverId, true);
  return <><button disabled={state.checking} onClick={() => void state.check()}>Check connection</button><p>{state.report?.serverId ?? "Unknown"}</p></>;
}
describe("connection checks across server navigation", () => {
  it("enables the new target and ignores stale results from the previous target", async () => {
    let finish!: (report: ServerConnectionReport) => void;
    inspect.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = render(<Harness identity='["local","a"]' serverId="a" />);
    fireEvent.click(screen.getByRole("button", { name: "Check connection" }));
    expect(screen.getByRole("button")).toBeDisabled();
    view.rerender(<Harness identity='["local","b"]' serverId="b" />);
    expect(screen.getByRole("button")).toBeEnabled();
    await act(async () => finish({ serverId: "a", runtimeStatus: "running", localAddress: "127.0.0.1:27015", externallyVerified: false, message: "Observed" }));
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.getByRole("button")).toBeEnabled();
  });
});
