import { describe, expect, it } from "vitest";
import {
  isJobProgressTerminal,
  resolveJobProgressPercent,
  type JobProgress,
} from "./models";

describe("job progress helpers", () => {
  it("preserves exact percentage progress when present", () => {
    const progress: JobProgress = {
      status: "running",
      step: "downloading",
      percent: 42,
    };

    expect(resolveJobProgressPercent(progress)).toBe(42);
  });

  it("maps completed step-based progress to 100 percent", () => {
    const progress: JobProgress = {
      status: "completed",
      step: "completed",
    };

    expect(resolveJobProgressPercent(progress)).toBe(100);
  });

  it("leaves in-flight step-based progress without a synthetic percentage", () => {
    const progress: JobProgress = {
      status: "running",
      step: "extracting",
    };

    expect(resolveJobProgressPercent(progress)).toBeUndefined();
  });

  it("identifies terminal job states", () => {
    expect(isJobProgressTerminal({ status: "completed", step: "completed" })).toBe(
      true,
    );
    expect(isJobProgressTerminal({ status: "failed", step: "failed" })).toBe(true);
    expect(isJobProgressTerminal({ status: "running", step: "verifying" })).toBe(
      false,
    );
  });
});
