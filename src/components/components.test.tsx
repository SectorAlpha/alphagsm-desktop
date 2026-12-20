import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

afterEach(cleanup);
import { MemoryRouter } from "react-router-dom";
import { StatCard } from "./StatCard";
import { JobTimeline } from "./JobTimeline";
import { ConsolePanel } from "./ConsolePanel";
import { Sidebar } from "./Sidebar";
import type { JobRecord } from "../features/jobs/jobStore";

describe("StatCard", () => {
  it("renders label and value", () => {
    render(<StatCard label="Active Servers" value={3} />);

    expect(screen.getByText("Active Servers")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
  });

  it("renders optional detail text", () => {
    render(<StatCard label="Runtime" value="Docker" detail="All containers healthy" />);

    expect(screen.getByText("All containers healthy")).toBeInTheDocument();
  });
});

describe("JobTimeline", () => {
  it("shows empty state when no jobs", () => {
    render(<JobTimeline jobs={[]} />);

    expect(screen.getByText(/No active or recent jobs/i)).toBeInTheDocument();
  });

  it("renders a job entry with status", () => {
    const job: JobRecord = {
      id: "job-1",
      command: "start",
      serverId: "tf2-main",
      serverName: "TF2 Main",
      startedAt: Date.now(),
      finishedAt: null,
      status: "running",
      exitCode: null,
      progress: [],
      rawLines: [],
    };

    render(<JobTimeline jobs={[job]} />);

    expect(screen.getByText("start")).toBeInTheDocument();
    expect(screen.getByText("TF2 Main")).toBeInTheDocument();
  });
});

describe("ConsolePanel", () => {
  it("shows waiting message when connected but no output", () => {
    render(<ConsolePanel output="" connected height={240} />);

    expect(screen.getByText(/Waiting for streamed terminal output/i)).toBeInTheDocument();
  });

  it("shows output when provided", () => {
    render(<ConsolePanel output="Server is running" connected height={240} />);

    expect(screen.getByText("Server is running")).toBeInTheDocument();
  });

  it("shows disconnected message when not connected", () => {
    render(<ConsolePanel output="" connected={false} height={240} />);

    expect(screen.getByText(/No output available/i)).toBeInTheDocument();
  });
});

describe("Sidebar", () => {
  const sections = [
    { path: "/", navLabel: "Overview" },
    { path: "/servers", navLabel: "Servers" },
  ];

  it("renders all navigation links", () => {
    render(
      <MemoryRouter>
        <Sidebar sections={sections} />
      </MemoryRouter>,
    );

    expect(screen.getByText("Overview")).toBeInTheDocument();
    expect(screen.getByText("Servers")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "alphagsm-desktop" })).toBeInTheDocument();
  });
});
