export type JobFailureKind =
  | "not-set-up"
  | "unknown-server"
  | "unknown-command"
  | "busy"
  | "interrupted"
  | "download"
  | "docker"
  | "config"
  | "generic";

export type JobFailureSummary = { message: string; hint?: string; kind: JobFailureKind };

export type JobFailureInput = {
  stdout: readonly string[];
  stderr: readonly string[];
  exitCode: number | null;
  command: string;
  serverId?: string | null;
};

const NOT_SET_UP: JobFailureSummary = {
  kind: "not-set-up",
  message: "This server isn't set up yet.",
  hint: "Run Download & set up first.",
};
const DOCKER: JobFailureSummary = {
  kind: "docker",
  message: "AlphaGSM can't reach Docker.",
  hint: "Make sure Docker is installed and running, then try again.",
};
const DOWNLOAD: JobFailureSummary = {
  kind: "download",
  message: "The game files couldn't be downloaded.",
  hint: "Check this machine's internet connection, then try again.",
};
const BUSY: JobFailureSummary = {
  kind: "busy",
  message: "This server is busy with another operation.",
  hint: "Wait for it to finish, then try again.",
};

/** Lines that open AlphaGSM's usage/help dump; everything from here on is help, not a reason. */
const HELP_START = [
  /^AlphaGSM\s+—/,
  /^Top-level commands:/,
  /^\S*alphagsm\S*\s+(SERVER|COUNT|--)/i,
  /^Everyday flow:/,
];
/** True when a line opens AlphaGSM's help dump; collectors stop keeping a stream's diagnostics from here. */
export function isHelpStart(line: string): boolean {
  const trimmed = line.trim();
  return HELP_START.some((pattern) => pattern.test(trimmed));
}
/** Copyright footer lines that may appear without the rest of the help dump. */
const FOOTER = [/^Licensed under /, /^Developed by /, /^full list of contributors/, /^Source and issues:/, /^Docs:/, /^Contact:/];
const ERROR_BANNER = /^Error running command$/i;
const NOISE = [/^Retrying in \d+ seconds/i, /^\d+(\.\d+)?%$/];

function meaningful(lines: readonly string[]): string[] {
  const kept: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (isHelpStart(line)) break;
    if (!line || FOOTER.some((pattern) => pattern.test(line)) || NOISE.some((pattern) => pattern.test(line))) continue;
    kept.push(line);
  }
  return kept;
}

function exitHint(exitCode: number | null) {
  return `AlphaGSM stopped with exit code ${exitCode}. Open the job output for details.`;
}

/** The CLI's own reason: the line after "Error running command", else the last meaningful line. */
function findReason(stderr: string[], stdout: string[]): string | undefined {
  for (const lines of [stderr, stdout]) {
    let reason: string | undefined;
    lines.forEach((line, index) => {
      if (ERROR_BANNER.test(line)) {
        const next = lines.slice(index + 1).find((candidate) => !ERROR_BANNER.test(candidate));
        if (next) reason = next;
      }
    });
    if (reason) return reason.replace(/^Error:\s*/, "");
  }
  const last = stderr.at(-1) ?? stdout.at(-1);
  return last?.replace(/^Error:\s*/, "");
}

/** Commands whose refused connections can only be a failed download. */
const DOWNLOADING_COMMANDS = new Set(["setup", "update", "create"]);

function classify(lines: string[], command: string): JobFailureKind | undefined {
  // SSH transport errors pass through as the reason; a later SSH-aware summary classifies them.
  const candidates = lines.filter((line) => !/^ssh:/i.test(line));
  const text = candidates.join("\n");
  if (/Cannot connect to the Docker daemon|Docker daemon not reachable|Error executing docker/i.test(text)) return "docker";
  if (/Error downloading|can't download/i.test(text)
    || (DOWNLOADING_COMMANDS.has(command) && /Connection refused/i.test(text))) return "download";
  if (/Server state is busy/i.test(text)) return "busy";
  if (/isn't set up yet/i.test(text)) return "not-set-up";
  return undefined;
}

function unknownServer(lines: string[], serverId?: string | null): JobFailureSummary {
  const fromOutput = lines.map((line) => /conf\/([^/\s]+)\.json/.exec(line)?.[1]).find(Boolean);
  const name = serverId || fromOutput;
  return {
    kind: "unknown-server",
    message: name ? `AlphaGSM can't find server '${name}'.` : "AlphaGSM can't find that server.",
    hint: "Check the server name, or create the server first.",
  };
}

function fromReason(reason: string, input: JobFailureInput): JobFailureSummary | undefined {
  if (/^'[\w.-]+'$/.test(reason)) return NOT_SET_UP; // raw KeyError: a setting setup would have written
  if (/^No Port$/i.test(reason)) {
    return { kind: "config", message: "No port was chosen for this server.", hint: "Choose a port, then run setup again." };
  }
  const invalidNumber = /^invalid literal for int\(\) with base 10: '(.*)'$/.exec(reason);
  if (invalidNumber) {
    return { kind: "config", message: `'${invalidNumber[1]}' isn't a valid number.`, hint: "Enter a whole number, then try again." };
  }
  const banned = /^(\S+) is a banned server name/.exec(reason);
  if (banned) {
    return {
      kind: "config",
      message: `'${banned[1]}' can't be used as a server name because it matches an AlphaGSM command.`,
      hint: "Choose a different server name.",
    };
  }
  if (/^No log file found/i.test(reason)) {
    return { kind: "generic", message: "This server has no log file yet.", hint: "Start the server to create one." };
  }
  if (/^Can't find server$/i.test(reason)) return unknownServer([], input.serverId);
  return undefined;
}

/** Turn AlphaGSM's raw output into one plain failure reason and, where possible, the next step. */
export function summarizeJobFailure(input: JobFailureInput): JobFailureSummary {
  if (input.exitCode === null) {
    return {
      kind: "interrupted",
      message: "The operation stopped before it finished.",
      hint: "Check the server's status before trying again.",
    };
  }
  const stderr = meaningful(input.stderr);
  const stdout = meaningful(input.stdout);
  const all = [...stderr, ...stdout];
  // stdout carries progress, retries and game logs, so it only classifies a failure when stderr is silent.
  const kind = classify(stderr.length ? stderr : stdout, input.command);

  // Improved CLI format: "Error: <what>: <why>" then an optional "Hint: <next step>".
  const errorAt = stderr.findIndex((line) => /^Error:\s*\S/.test(line));
  const hintLine = errorAt >= 0 ? stderr.slice(errorAt + 1).find((line) => /^Hint:\s*\S/.test(line)) : undefined;
  if (errorAt >= 0 && hintLine) {
    return { kind: kind ?? "generic", message: stderr[errorAt].replace(/^Error:\s*/, ""), hint: hintLine.replace(/^Hint:\s*/, "") };
  }

  if (kind === "docker") return DOCKER;
  if (kind === "download") return DOWNLOAD;
  if (kind === "busy") return BUSY;
  if (kind === "not-set-up") return NOT_SET_UP;
  if (stderr.some((line) => /^Can't find server$/i.test(line))) return unknownServer(all, input.serverId);
  if (all.some((line) => /^Unknown command$/i.test(line))) {
    return {
      kind: "unknown-command",
      message: `This AlphaGSM version doesn't support '${input.command}'.`,
      hint: "Update AlphaGSM, then try again.",
    };
  }

  const reason = findReason(stderr, stdout);
  if (!reason) {
    return { kind: "generic", message: "The operation failed and AlphaGSM didn't say why.", hint: exitHint(input.exitCode) };
  }
  return fromReason(reason, input) ?? { kind: "generic", message: reason, hint: exitHint(input.exitCode) };
}

/**
 * One line saying why a finished command failed, for screens that show its output underneath.
 * The exit-code fallback hint is left out: it belongs with the output, not in the headline.
 */
export function commandFailureHeadline(
  result: { stdout?: string; stderr?: string; exitCode: number | null },
  command: string,
  serverId?: string | null,
): string {
  const { message, hint } = summarizeJobFailure({
    stdout: (result.stdout ?? "").split("\n"),
    stderr: (result.stderr ?? "").split("\n"),
    exitCode: result.exitCode,
    command,
    serverId,
  });
  if (!hint || hint === exitHint(result.exitCode)) return message;
  return `${/[.!?]$/.test(message) ? message : `${message}.`} ${hint}`;
}
