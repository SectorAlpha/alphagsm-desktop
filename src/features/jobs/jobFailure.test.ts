import { describe, expect, it } from "vitest";
import { commandFailureHeadline, isHelpStart, summarizeJobFailure } from "./jobFailure";
import { createJobRecord, finalizeJobRecord } from "./jobStore";
import setupNoaskNoport from "./__fixtures__/alphagsm/setup-noask-noport.txt?raw";
import startNotSetup from "./__fixtures__/alphagsm/start-not-setup.txt?raw";
import unknownStart from "./__fixtures__/alphagsm/unknown-start.txt?raw";
import backupNotSetup from "./__fixtures__/alphagsm/backup-not-setup.txt?raw";
import createDup from "./__fixtures__/alphagsm/create-dup.txt?raw";
import stopNotRunning from "./__fixtures__/alphagsm/stop-not-running.txt?raw";
import badSubcommand from "./__fixtures__/alphagsm/bad-subcommand.txt?raw";
import reservedName from "./__fixtures__/alphagsm/reserved-name.txt?raw";
import setBadPort from "./__fixtures__/alphagsm/set-bad-port.txt?raw";
import logsNone from "./__fixtures__/alphagsm/logs-none.txt?raw";
import downloadUnreachable from "./__fixtures__/alphagsm/download-unreachable.txt?raw";
import dockerDaemonUnreachable from "./__fixtures__/alphagsm/docker-daemon-unreachable.txt?raw";

/**
 * Fixtures in __fixtures__/alphagsm/*.txt are real AlphaGSM CLI captures, one case per file:
 *
 *   # exit: <code>
 *   --- stdout
 *   <stdout lines>
 *   --- stderr
 *   <stderr lines>
 *
 * Personal paths are replaced with /home/user/...
 */
const fixtures: Record<string, string> = {
  "setup-noask-noport": setupNoaskNoport,
  "start-not-setup": startNotSetup,
  "unknown-start": unknownStart,
  "backup-not-setup": backupNotSetup,
  "create-dup": createDup,
  "stop-not-running": stopNotRunning,
  "bad-subcommand": badSubcommand,
  "reserved-name": reservedName,
  "set-bad-port": setBadPort,
  "logs-none": logsNone,
  "download-unreachable": downloadUnreachable,
  "docker-daemon-unreachable": dockerDaemonUnreachable,
};

function loadFixture(name: string) {
  const text = fixtures[name];
  if (text === undefined) throw new Error(`Missing fixture ${name}`);
  const lines = text.split("\n");
  const exitCode = Number(/^# exit: (-?\d+)$/.exec(lines[0] ?? "")?.[1]);
  const stdoutAt = lines.indexOf("--- stdout");
  const stderrAt = lines.indexOf("--- stderr");
  return {
    exitCode,
    stdout: lines.slice(stdoutAt + 1, stderrAt),
    stderr: lines.slice(stderrAt + 1),
  };
}

function summarizeFixture(name: string, command: string, serverId: string | null = "mc1") {
  return summarizeJobFailure({ ...loadFixture(name), command, serverId });
}

describe("summarizeJobFailure with captured AlphaGSM output", () => {
  it("explains a server that has not been set up (raw KeyError)", () => {
    expect(summarizeFixture("start-not-setup", "start")).toEqual({
      kind: "not-set-up",
      message: "This server isn't set up yet.",
      hint: "Run Download & set up first.",
    });
  });

  it("treats a backup of an unset-up server as not set up", () => {
    expect(summarizeFixture("backup-not-setup", "backup")).toMatchObject({
      kind: "not-set-up",
      message: "This server isn't set up yet.",
    });
  });

  it("names the missing server without dumping help text", () => {
    const summary = summarizeFixture("unknown-start", "start", "nosuch");
    expect(summary).toMatchObject({ kind: "unknown-server", message: "AlphaGSM can't find server 'nosuch'." });
    expect(summary.message).not.toContain("OPTION");
    expect(summary.message).not.toContain("Contact:");
    expect(summary.hint ?? "").not.toContain("OPTION");
  });

  it("recovers the missing server name from the output when no server id is known", () => {
    expect(summarizeFixture("unknown-start", "start", null).message).toBe("AlphaGSM can't find server 'nosuch'.");
  });

  it("explains a setup with no port", () => {
    const summary = summarizeFixture("setup-noask-noport", "setup");
    expect(summary.kind).toBe("config");
    expect(summary.message).toContain("No port was chosen");
    expect(summary.hint).toBeTruthy();
  });

  it("passes a clear duplicate-create reason through", () => {
    const summary = summarizeFixture("create-dup", "create");
    expect(summary.message).toContain("already registered");
    expect(summary.kind).toBe("generic");
  });

  it("strips the Error: prefix from a stop of a stopped server", () => {
    expect(summarizeFixture("stop-not-running", "stop").message).toBe("Can't stop a server that isn't running");
  });

  it("reports an unsupported command without the help dump", () => {
    const summary = summarizeFixture("bad-subcommand", "update");
    expect(summary.kind).toBe("unknown-command");
    expect(summary.message).toContain("'update'");
    expect(summary.message).not.toContain("OPTION");
  });

  it("explains a reserved server name without the help dump", () => {
    const summary = summarizeFixture("reserved-name", "create", "status");
    expect(summary.kind).toBe("config");
    expect(summary.message).toContain("'status'");
    expect(summary.message).not.toContain("Contact:");
    expect(summary.hint).toBe("Choose a different server name.");
  });

  it("explains an invalid number", () => {
    const summary = summarizeFixture("set-bad-port", "set");
    expect(summary.kind).toBe("config");
    expect(summary.message).toBe("'abc' isn't a valid number.");
  });

  it("explains a missing log file without exposing the path", () => {
    const summary = summarizeFixture("logs-none", "logs");
    expect(summary.message).toBe("This server has no log file yet.");
    expect(summary.message).not.toContain("/home/user");
  });

  it("detects a download that could not reach the internet", () => {
    expect(summarizeFixture("download-unreachable", "setup")).toMatchObject({
      kind: "download",
      message: "The game files couldn't be downloaded.",
    });
  });

  it("detects an unreachable Docker daemon even when a later line is the reason", () => {
    expect(summarizeFixture("docker-daemon-unreachable", "connect")).toMatchObject({
      kind: "docker",
      message: "AlphaGSM can't reach Docker.",
    });
  });
});

describe("summarizeJobFailure rules", () => {
  it("reports a missing exit code as interrupted even after an earlier warning", () => {
    expect(summarizeJobFailure({
      stdout: ["Downloading 40%"], stderr: ["Warning: low disk space"], exitCode: null, command: "setup",
    })).toMatchObject({ kind: "interrupted", message: "The operation stopped before it finished." });
  });

  it("does not mistake game output that starts with AlphaGSM for the help dump", () => {
    expect(isHelpStart("AlphaGSM Server started")).toBe(false);
    expect(isHelpStart("/home/user/alphagsm/alphagsm SERVER start")).toBe(true);
    expect(summarizeJobFailure({
      stdout: ["AlphaGSM Server started", "Java was not found"], stderr: [], exitCode: 1, command: "start",
    })).toMatchObject({ kind: "generic", message: "Java was not found" });
  });

  it("falls back to the last meaningful stdout line and mentions the exit code", () => {
    const summary = summarizeJobFailure({
      stdout: ["Preparing", "Java was not found", "", "   "], stderr: [], exitCode: 1, command: "start",
    });
    expect(summary).toMatchObject({ kind: "generic", message: "Java was not found" });
    expect(summary.hint).toContain("exit code 1");
  });

  it("uses the improved CLI Error/Hint format verbatim", () => {
    expect(summarizeJobFailure({
      stdout: [], stderr: ["Error: Can't start mc1: the port 25565 is in use", "Hint: Stop the other server or pick another port."],
      exitCode: 4, command: "start",
    })).toEqual({
      kind: "generic",
      message: "Can't start mc1: the port 25565 is in use",
      hint: "Stop the other server or pick another port.",
    });
  });

  it("classifies the improved format while keeping its wording", () => {
    expect(summarizeJobFailure({
      stdout: [], stderr: ["Error: Can't start mc1: Docker daemon not reachable", "Hint: Start Docker Desktop."],
      exitCode: 1, command: "start",
    })).toEqual({ kind: "docker", message: "Can't start mc1: Docker daemon not reachable", hint: "Start Docker Desktop." });
  });

  it("passes an SSH connection refusal through as the reason instead of a download failure", () => {
    expect(summarizeJobFailure({
      stdout: [], stderr: ["ssh: connect to host box port 22: Connection refused"], exitCode: 255, command: "setup",
    })).toMatchObject({ kind: "generic", message: "ssh: connect to host box port 22: Connection refused" });
  });

  it.each(["stop", "status"])("does not call a refused connection during %s a download failure", (command) => {
    const summary = summarizeJobFailure({
      stdout: [], stderr: ["Error running command", "RCON: [Errno 111] Connection refused"], exitCode: 1, command,
    });
    expect(summary).toMatchObject({ kind: "generic", message: "RCON: [Errno 111] Connection refused" });
  });

  it("treats a refused connection during setup as a download failure", () => {
    expect(summarizeJobFailure({
      stdout: [], stderr: ["Error running command", "[Errno 111] Connection refused"], exitCode: 1, command: "setup",
    }).kind).toBe("download");
  });

  it("does not let a retried download or game log on stdout override the stderr reason", () => {
    expect(summarizeJobFailure({
      stdout: [
        "Error downloading server.jar: [Errno 111] Connection refused", "Retrying in 5 seconds...", "Downloaded server.jar",
        "[Server] Cannot connect to the Docker daemon (game log noise)",
      ],
      stderr: ["Error running command", "Java is required but was not found"],
      exitCode: 1, command: "setup",
    })).toMatchObject({ kind: "generic", message: "Java is required but was not found" });
  });

  it("detects a busy server", () => {
    expect(summarizeJobFailure({
      stdout: [], stderr: ["Error running command", "Server state is busy: backup in progress"], exitCode: 1, command: "start",
    }).kind).toBe("busy");
  });

  it("maps the improved not-set-up wording", () => {
    expect(summarizeJobFailure({
      stdout: [], stderr: ["Error running command", "mc1 isn't set up yet"], exitCode: 3, command: "start",
    })).toMatchObject({ kind: "not-set-up", hint: "Run Download & set up first." });
  });

  it("gives a useful message when there is no output at all", () => {
    const summary = summarizeJobFailure({ stdout: [], stderr: [], exitCode: 2, command: "backup" });
    expect(summary.kind).toBe("generic");
    expect(summary.message).toBe("The operation failed and AlphaGSM didn't say why.");
    expect(summary.message).not.toMatch(/exit code/i);
    expect(summary.hint).toContain("exit code 2");
  });
});

describe("finalizeJobRecord", () => {
  it("treats a missing exit code as failed", () => {
    expect(finalizeJobRecord(createJobRecord("start"), null).status).toBe("failed");
  });
});

describe("commandFailureHeadline", () => {
  it("leaves the exit-code fallback hint out of the headline", () => {
    expect(commandFailureHeadline({ stderr: "Something odd happened\n", exitCode: 3 }, "start", "tf2-main"))
      .toBe("Something odd happened");
  });

  it("punctuates a reason before its next step", () => {
    expect(commandFailureHeadline({ stderr: "Error: no port: none chosen\nHint: Choose a port.\n", exitCode: 1 }, "setup"))
      .toBe("no port: none chosen. Choose a port.");
  });

  it("keeps the next step for a command that never finished", () => {
    expect(commandFailureHeadline({ exitCode: null }, "start"))
      .toBe("The operation stopped before it finished. Check the server's status before trying again.");
  });
});
