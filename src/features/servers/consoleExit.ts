import { summarizeJobFailure } from "../jobs/jobFailure";

export type ConsoleExitSummary = { failed: boolean; message: string };

const ENDED = "Console session ended.";
const NOT_RUNNING = "Console ended: server isn't running. Start the server, then connect again.";

/** How many of the last non-empty lines may hold the connector's reason for ending. */
const REASON_TAIL_LINES = 10;

/** What each runtime prints when there is no live server session to attach to. */
const NOT_RUNNING_PATTERNS = [
  /There is no screen to be resumed/i, // screen
  /no server running on/i, // tmux, no server at all
  /can't find session/i, // tmux, no session for this server
  /cannot attach to a stopped container/i, // docker
  /No such container/i, // docker, container removed
  /^No log file found/i, // subprocess backend before the first start
  /\bisn't running\b|\bis not running\b/i, // improved CLI wording
];

// CSI sequences (colours, cursor moves) and OSC sequences (window titles) from the PTY.
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

function transcriptLines(transcript: string): string[] {
  return transcript.replace(ESCAPES, "").split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean);
}

function sentence(text: string) {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * Says why a console ended, from what the connector printed and its exit code.
 * The PTY merges stdout and stderr, so the whole transcript is read as one stream.
 */
export function describeConsoleExit(
  transcript: string,
  exitCode: number | null,
  serverId?: string | null,
): ConsoleExitSummary {
  // null means the bridge closed or killed the connector itself: there is no failure to explain.
  // 0 is a clean detach, even if the game logged something like "Steam is not running" earlier.
  if (exitCode === null || exitCode === 0) return { failed: false, message: ENDED };
  const lines = transcriptLines(transcript);
  const summary = summarizeJobFailure({ stdout: lines, stderr: [], exitCode, command: "connect", serverId });
  // Only the connector's last words say why it ended; older lines are game or plugin output.
  const tail = lines.slice(-REASON_TAIL_LINES);
  // A missing Docker daemon also mentions "running"; its own summary is the clearer reason.
  if (summary.kind !== "docker" && tail.some((line) => NOT_RUNNING_PATTERNS.some((pattern) => pattern.test(line)))) {
    return { failed: true, message: NOT_RUNNING };
  }
  const hint = summary.hint ? ` ${sentence(summary.hint.replace(/ Open the job output for details\.$/, ""))}` : "";
  return { failed: true, message: `Console ended: ${sentence(summary.message)}${hint}` };
}
