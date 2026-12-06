import { readFileSync, readdirSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { setTimeout as pause } from "node:timers/promises";

function hasExited(child) {
  return child.exitCode != null || child.signalCode != null;
}

function signalAndWait(child, signal, timeoutMs) {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const finish = (error, exited) => {
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
      if (error) reject(error);
      else resolve(exited);
    };
    const onExit = () => finish(null, true);
    const onError = (error) => finish(error, false);
    const timer = setTimeout(() => finish(null, false), timeoutMs);
    child.once("exit", onExit);
    child.once("error", onError);
    try {
      if (hasExited(child)) finish(null, true);
      else child.kill(signal);
    } catch (error) {
      finish(error, false);
    }
  });
}

function ownedFixtureProcess(pid, fixtureRoot) {
  if (pid === process.pid) return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
    if (fields[0] === "Z" || fields[0] === "X") return null;
    const environment = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    if (!environment.includes(`ALPHAGSM_CONSOLE_FIXTURE_ROOT=${fixtureRoot}`)) return null;
    return { pid, startTime: fields[19] };
  } catch (error) {
    if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code)) return null;
    throw error;
  }
}

function ownedFixtureProcesses(fixtureRoot) {
  return readdirSync("/proc").filter((entry) => /^\d+$/.test(entry))
    .map((entry) => ownedFixtureProcess(Number(entry), fixtureRoot)).filter(Boolean);
}

function signalOwnedFixtureProcesses(fixtureRoot, signal) {
  for (const owned of ownedFixtureProcesses(fixtureRoot)) {
    // Recheck both ownership and process birth time before signalling a PID.
    if (ownedFixtureProcess(owned.pid, fixtureRoot)?.startTime !== owned.startTime) continue;
    try { process.kill(owned.pid, signal); }
    catch (error) { if (error.code !== "ESRCH") throw error; }
  }
}

async function waitForOwnedFixtureExit(fixtureRoot, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (ownedFixtureProcesses(fixtureRoot).length) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return false;
    await pause(Math.min(20, remaining));
  }
  return true;
}

export async function terminateOwnedDriver(child, { graceMs = 5000, killMs = 5000, fixtureRoot } = {}) {
  const exited = await signalAndWait(child, "SIGTERM", graceMs)
    || await signalAndWait(child, "SIGKILL", killMs);
  if (!exited) throw new Error("The owned desktop test driver did not exit after forced termination.");
  if (process.platform !== "linux" || fixtureRoot === undefined) return;
  // The driver can exit before its app or background CLI children. Only the
  // exact random fixture marker inherited at launch grants cleanup ownership.
  signalOwnedFixtureProcesses(fixtureRoot, "SIGTERM");
  if (await waitForOwnedFixtureExit(fixtureRoot, graceMs)) return;
  signalOwnedFixtureProcesses(fixtureRoot, "SIGKILL");
  if (await waitForOwnedFixtureExit(fixtureRoot, killMs)) return;
  throw new Error("Owned desktop fixture processes did not exit before directory cleanup.");
}
