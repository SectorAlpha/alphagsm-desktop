import type { JobProgress } from "../../domain/models";

const percentPattern = /(\d+(?:\.\d+)?)%/g;

export type ProgressPhase = JobProgress["step"];

const phasePatterns: Array<{ pattern: RegExp; step: ProgressPhase }> = [
  // Anchored so summaries such as "0 errors" do not read as a failure.
  { pattern: /^\s*(Error|ERROR)[: ]|\b[Ff]ailed\b|\bFAILED\b/, step: "failed" },
  { pattern: /complet|finish|done|success/i, step: "completed" },
  { pattern: /extract/i, step: "extracting" },
  { pattern: /apply|patch/i, step: "applying" },
  { pattern: /creating.*world|generating.*world/i, step: "applying" },
  { pattern: /verif|check|validat/i, step: "verifying" },
  { pattern: /prepar|initiali|setup/i, step: "preparing" },
  { pattern: /download|fetch|pull/i, step: "downloading" },
  { pattern: /queue|wait/i, step: "queued" },
];

export function parseProgressLine(line: string): JobProgress | null {
  if (!line.trim()) {
    return null;
  }

  // One line can carry several redraws of a progress bar; the last is current.
  const percentMatch = [...line.matchAll(percentPattern)].pop();
  if (percentMatch) {
    return {
      status: "running",
      step: "downloading",
      percent: Math.round(Number(percentMatch[1])),
      message: "Downloading",
    };
  }

  for (const { pattern, step } of phasePatterns) {
    if (pattern.test(line)) {
      return { status: "running", step, message: line.trim() };
    }
  }

  return null;
}

export function normalizeProgressLines(lines: string[]): JobProgress[] {
  const results: JobProgress[] = [];
  for (const line of lines) {
    const progress = parseProgressLine(line);
    if (progress) {
      results.push(progress);
    }
  }

  return results;
}

export function latestMeaningfulPhase(
  progress: JobProgress[],
): ProgressPhase | null {
  for (let i = progress.length - 1; i >= 0; i--) {
    const item = progress[i];
    if (item) {
      return item.step;
    }
  }

  return null;
}
