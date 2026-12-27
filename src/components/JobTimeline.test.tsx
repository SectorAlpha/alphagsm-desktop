import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { JobTimeline } from "./JobTimeline";
import { appendJobLine, createJobRecord, finalizeJobRecord, type JobRecord } from "../features/jobs/jobStore";
import { summarizeJobFailure } from "../features/jobs/jobFailure";
import startNotSetup from "../features/jobs/__fixtures__/alphagsm/start-not-setup.txt?raw";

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
    render(<JobTimeline jobs={[finalizeJobRecord(createJobRecord("old operation"), 0)]} />);
    expect(screen.getByText("old operation")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.queryByText("Job output")).not.toBeInTheDocument();
  });
});

function notSetUpStartJob(): JobRecord {
  const stderr = startNotSetup.split("--- stderr\n")[1].trim().split("\n");
  const failure = summarizeJobFailure({ stdout: [], stderr, exitCode: 3, command: "start", serverId: "main" });
  const job = stderr.reduce((record, line) => appendJobLine(record, line), createJobRecord("start", { serverId: "main" }));
  return { ...finalizeJobRecord(job, 3), error: failure.message, errorHint: failure.hint, failureKind: failure.kind };
}

describe("JobTimeline failure visibility", () => {
  it("failed job shows reason and hint visibly", () => {
    const { container } = render(<JobTimeline jobs={[notSetUpStartJob()]} />);
    expect(screen.getByRole("alert")).toHaveTextContent("This server isn't set up yet.");
    expect(screen.getByText("This server isn't set up yet.")).toBeVisible();
    expect(screen.getByText("Run Download & set up first.")).toBeVisible();
    expect(screen.getByText(/'exe_name'/)).toBeVisible();
    expect(container.querySelector("details")).toHaveAttribute("open");
  });

  it("never uses a progress message as a failed job's summary", () => {
    const job = {
      ...notSetUpStartJob(),
      error: null,
      errorHint: null,
      progress: [{ status: "failed" as const, step: "failed" as const, message: "Error running command" }],
    };
    const { container } = render(<JobTimeline jobs={[job]} />);
    expect(container.querySelector(".job-entry-message")).not.toBeInTheDocument();
  });

  it("opens the output when a running job fails", () => {
    const failed = notSetUpStartJob();
    const view = render(<JobTimeline jobs={[{ ...failed, status: "running", error: null, errorHint: null, finishedAt: null, exitCode: null }]} />);
    expect(view.container.querySelector("details")).not.toHaveAttribute("open");
    view.rerender(<JobTimeline jobs={[failed]} />);
    expect(view.container.querySelector("details")).toHaveAttribute("open");
  });

  it("completed job keeps output collapsed", () => {
    const job = finalizeJobRecord(appendJobLine(createJobRecord("start"), "Server started"), 0);
    const { container } = render(<JobTimeline jobs={[job]} />);
    expect(container.querySelector("details")).not.toHaveAttribute("open");
    expect(screen.getByText("Server started", { selector: "pre" })).not.toBeVisible();
  });
});

describe("JobTimeline failed job without a saved reason", () => {
  it("shows a fallback line for a restored failed job with no error or output", () => {
    render(<JobTimeline jobs={[finalizeJobRecord(createJobRecord("update"), 7)]} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/^This job failed\. Its output wasn't saved\.$/);
  });

  it("points to the output when a failed job has output but no reason", () => {
    render(<JobTimeline jobs={[finalizeJobRecord(appendJobLine(createJobRecord("update"), "boom"), 7)]} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/^This job failed\. Check the job output below\.$/);
  });
});
