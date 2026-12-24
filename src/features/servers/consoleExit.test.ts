import { describe, expect, it } from "vitest";
import { describeConsoleExit } from "./consoleExit";

const NOT_RUNNING = "Console ended: server isn't running. Start the server, then connect again.";

describe("describeConsoleExit", () => {
  it("says the server isn't running when screen has no session to resume", () => {
    const transcript = [
      "Script started, output log file is '/dev/null'.",
      "There is no screen to be resumed matching AlphaGSM#tf2-main.",
      "Script done.",
      "Error running Command",
      "Screen Failed with return value: 1",
      "",
    ].join("\r\n");
    expect(describeConsoleExit(transcript, 1, "tf2-main")).toEqual({ failed: true, message: NOT_RUNNING });
  });

  it.each([
    ["tmux", "no server running on /tmp/tmux-1000/default\r\nError running command\r\ntmux attach failed with return value: 1\r\n"],
    ["tmux session", "can't find session: AlphaGSM#tf2-main\r\n"],
    ["docker", "You cannot attach to a stopped container, start it first\r\nError running Command\r\ndocker attach failed with return value: 1\r\n"],
    ["docker missing container", "Error response from daemon: No such container: alphagsm-tf2-main\r\n"],
    ["subprocess", "Error running command\r\nNo log file found for 'tf2-main'\r\n"],
    ["improved CLI", "Error: Can't connect: the server isn't running\r\nHint: Start the server first.\r\n"],
  ])("recognises a stopped server from %s", (_name, transcript) => {
    expect(describeConsoleExit(transcript, 1, "tf2-main")).toEqual({ failed: true, message: NOT_RUNNING });
  });

  it("uses AlphaGSM's own reason for other failures", () => {
    const transcript = "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\r\n"
      + "Error running Command\r\ndocker attach failed with return value: 1\r\n";
    expect(describeConsoleExit(transcript, 1, "tf2-main")).toEqual({
      failed: true,
      message: "Console ended: AlphaGSM can't reach Docker. Make sure Docker is installed and running, then try again.",
    });
  });

  it("strips terminal escape codes before reading the reason", () => {
    const transcript = "\u001b[?1049h\u001b[1;31mError running command\u001b[0m\r\n\u001b[1mSomething odd happened\u001b[0m\r\n";
    expect(describeConsoleExit(transcript, 2, "tf2-main")).toEqual({
      failed: true,
      message: "Console ended: Something odd happened. AlphaGSM stopped with exit code 2.",
    });
  });

  it("ignores a game's own 'is not running' log line when the console detached cleanly", () => {
    const transcript = "[Server] Steam is not running, continuing offline\r\nPlayers: 3\r\n[detached from 123.AlphaGSM#tf2-main]\r\n";
    expect(describeConsoleExit(transcript, 0, "tf2-main")).toEqual({ failed: false, message: "Console session ended." });
  });

  it("only reads the not-running reason from the end of the output", () => {
    const older = ["[Server] Steam is not running, continuing offline"];
    const later = Array.from({ length: 12 }, (_, index) => `Players: ${index}`);
    const transcript = [...older, ...later, "Error running command", "Screen Failed with return value: 1"].join("\r\n");
    expect(describeConsoleExit(transcript, 1, "tf2-main")).toEqual({
      failed: true,
      message: "Console ended: Screen Failed with return value: 1. AlphaGSM stopped with exit code 1.",
    });
  });

  it("reports a plain end for a clean detach or a closed session", () => {
    expect(describeConsoleExit("[detached from 123.AlphaGSM#tf2-main]\r\n", 0, "tf2-main")).toEqual({
      failed: false,
      message: "Console session ended.",
    });
    expect(describeConsoleExit("", null, "tf2-main")).toEqual({ failed: false, message: "Console session ended." });
  });
});
