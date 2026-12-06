import { describe, expect, it } from "vitest";
import {
  latestMeaningfulPhase,
  normalizeProgressLines,
  parseProgressLine,
} from "./progressParser";

describe("parseProgressLine", () => {
  it("extracts percent progress from AlphaGSM download output", () => {
    expect(parseProgressLine(" 62.0% 1048576 / 1690828")).toEqual({
      status: "running",
      step: "downloading",
      percent: 62,
      message: "Downloading",
    });
  });

  it("rounds floating-point percent values", () => {
    expect(parseProgressLine("99.7%")).toEqual({
      status: "running",
      step: "downloading",
      percent: 100,
      message: "Downloading",
    });
  });

  it("maps textual phases when percent is unavailable", () => {
    expect(parseProgressLine("Applying files...")).toEqual({
      status: "running",
      step: "applying",
      message: "Applying files...",
    });
  });

  it("maps extracting phase", () => {
    const result = parseProgressLine("Extracting archive contents");
    expect(result?.step).toBe("extracting");
  });

  it("maps verifying phase", () => {
    const result = parseProgressLine("Verifying file integrity");
    expect(result?.step).toBe("verifying");
  });

  it("maps error phase", () => {
    const result = parseProgressLine("Error: download failed");
    expect(result?.step).toBe("failed");
  });

  it("maps completed phase", () => {
    const result = parseProgressLine("Download completed successfully.");
    expect(result?.step).toBe("completed");
  });

  it("returns null for blank lines", () => {
    expect(parseProgressLine("")).toBeNull();
    expect(parseProgressLine("   ")).toBeNull();
  });

  it("returns null for unmatchable lines", () => {
    expect(parseProgressLine("L 05/01/2026 - 09:18:43: Server heartbeat stable")).toBeNull();
  });
});

describe("normalizeProgressLines", () => {
  it("tracks world generation as a step without inventing a percentage", () => {
    expect(parseProgressLine("Creating your world. Larger worlds can take several minutes.")).toEqual({
      status: "running", step: "applying", message: "Creating your world. Larger worlds can take several minutes.",
    });
  });
  it("collects only parseable lines", () => {
    const lines = [
      "L 05/01/2026: heartbeat",
      " 50.0% 500 / 1000",
      "Extracting...",
      "random log noise",
    ];

    const result = normalizeProgressLines(lines);
    expect(result).toHaveLength(2);
    expect(result[0]?.step).toBe("downloading");
    expect(result[1]?.step).toBe("extracting");
  });
});

describe("latestMeaningfulPhase", () => {
  it("returns the last phase in the list", () => {
    const progress = normalizeProgressLines([
      "Preparing...",
      "50.0% done",
      "Applying...",
    ]);
    expect(latestMeaningfulPhase(progress)).toBe("applying");
  });

  it("returns null for empty progress", () => {
    expect(latestMeaningfulPhase([])).toBeNull();
  });
});
