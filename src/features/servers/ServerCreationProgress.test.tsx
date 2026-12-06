import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { createJobRecord, finalizeJobRecord } from "../jobs/jobStore";
import { ServerCreationProgress } from "./ServerCreationProgress";

afterEach(cleanup);

it("continues a completed download through the server's guided start controls", () => {
  const job = finalizeJobRecord(createJobRecord("create", { serverId: "friday", target: { transport: "local" }, install: { moduleId: "terraria.vanilla", runSetup: true } }), 0);
  render(<MemoryRouter><ServerCreationProgress job={job}
    submission={{ target: { transport: "local" }, serverId: "friday", moduleId: "terraria.vanilla", runSetup: true, bannerStyle: "default" }}
    partialServer={false} canRetry={false} onRetry={vi.fn()} inventoryMessage="" />
  </MemoryRouter>);
  expect(screen.getByRole("link", { name: "Start & join" })).toHaveAttribute("href", "/servers/friday?source=local");
  expect(screen.queryByRole("button", { name: "Start server" })).not.toBeInTheDocument();
});
