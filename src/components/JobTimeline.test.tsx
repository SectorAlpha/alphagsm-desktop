import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { JobTimeline } from "./JobTimeline";
import { appendJobLine, createJobRecord, finalizeJobRecord } from "../features/jobs/jobStore";

afterEach(cleanup);

describe("JobTimeline job attribution and progress", () => {
  it("shows saved SSH machine identity and useful failure diagnostics", () => {
    const job = {
      ...finalizeJobRecord(createJobRecord("setup", { serverId: "main", target: { transport: "ssh", nodeId: "west-01", nodeName: "West machine" } }), 1),
      error: "Remote module catalog is unavailable",
    };
    render(<JobTimeline jobs={[job]} />);
    expect(screen.getByText(/West machine/)).toBeInTheDocument();
    expect(screen.getByText(/west-01/)).toBeInTheDocument();
    expect(screen.getByText(job.error)).toBeInTheDocument();
  });

  it.each([0, 1])("shows terminal status after downloading exits with code %i", (code) => {
    const job = finalizeJobRecord(appendJobLine(createJobRecord("setup"), "Downloading game files"), code);
    render(<JobTimeline jobs={[job]} />);
    expect(screen.getByText(code === 0 ? "Completed" : "Failed")).toBeInTheDocument();
    expect(screen.queryByText("Downloading", { selector: ".job-entry-phase" })).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("shows indeterminate progress with a meaningful step when percent is unknown", () => {
    const job = appendJobLine(createJobRecord("setup"), "Preparing manager container");
    render(<JobTimeline jobs={[job]} />);
    expect(screen.getByText("Preparing")).toBeInTheDocument();
    const progress = screen.getByRole("progressbar");
    expect(progress).not.toHaveAttribute("aria-valuenow");
    expect(progress).toHaveAttribute("aria-valuetext", "Preparing");
    expect(progress.querySelector(".job-progress-fill")).toHaveClass("job-progress-fill-indeterminate");
    expect(progress.querySelector(".job-progress-fill")).not.toHaveStyle({ width: "0%" });
  });

  it("exposes real percentage when it is available", () => {
    render(<JobTimeline jobs={[appendJobLine(createJobRecord("setup"), " 42.0% 42 / 100")]} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
  });

  it("shows the current setup step once a measured download ends", () => {
    const job = appendJobLine(appendJobLine(createJobRecord("setup"), "80%"), "Verifying game files");
    render(<JobTimeline jobs={[job]} />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "Verifying");
  });

  it("still displays saved records without target and error metadata", () => {
    render(<JobTimeline jobs={[finalizeJobRecord(createJobRecord("old operation"), null)]} />);
    expect(screen.getByText("old operation")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.queryByText("Job output")).not.toBeInTheDocument();
  });
});
