import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
export const TF2_PROFILE_MARKER = { schemaVersion: 1, purpose: "alphagsm-tf2-acceptance", serverId: "tf2-acceptance", moduleId: "teamfortress2" };
export function requireTf2ProcessPatches(marker) {
  const required = ["desktop-tf2-preserve-steam-sdk-v1", "desktop-valve-preserve-steam-sdk-v1",
    "desktop-process-launch-hook-v1", "desktop-source-process-console-v1", "desktop-tf2-process-console-v1", "desktop-valve-process-console-v1"];
  assert(Array.isArray(marker?.desktopPatches) && required.every((id) => marker.desktopPatches.includes(id)), "Update server tools before starting: required SDK and process-console patches are missing");
}

export function validateTf2ResumeProfile(root, profile) {
  const owned = realpathSync(root);
  const actual = realpathSync(profile);
  assert(!lstatSync(profile).isSymbolicLink() && lstatSync(profile).isDirectory()
    && path.dirname(actual) === owned && /^tf2-[A-Za-z0-9_-]+$/.test(path.basename(actual)), "Resume directory must be directly under the owned acceptance root");
  const marker = path.join(actual, ".tf2-acceptance-profile.json");
  try {
    const stat = lstatSync(marker);
    assert(stat.isFile() && !stat.isSymbolicLink());
    assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), TF2_PROFILE_MARKER);
  } catch (error) { throw new Error("The TF2 profile ownership marker is missing or invalid", { cause: error }); }
  return actual;
}

export function assertOwnedProfilePath(profile, target) {
  const root = realpathSync(profile);
  let cursor = path.resolve(target);
  const missing = [];
  try {
    while (true) {
      try { lstatSync(cursor); break; }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        missing.unshift(path.basename(cursor));
        const parent = path.dirname(cursor);
        assert.notEqual(parent, cursor);
        cursor = parent;
      }
    }
    const actual = path.join(realpathSync(cursor), ...missing);
    const relative = path.relative(root, actual);
    assert(relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  } catch (error) { throw new Error("A mutable path resolves outside the owned profile", { cause: error }); }
}

export function readTf2Activation(profile, managed) {
  const pointer = path.join(managed, ".runtime-current");
  assertOwnedProfilePath(profile, pointer);
  assert(lstatSync(pointer).isFile() && !lstatSync(pointer).isSymbolicLink(), "Invalid runtime activation pointer");
  const version = readFileSync(pointer, "utf8").trim();
  assert(/^[A-Fa-f0-9-]+$/.test(version), "Invalid runtime activation identifier");
  const active = path.join(managed, "runtimes", version);
  assertOwnedProfilePath(profile, active);
  const file = path.join(active, ".desktop-runtime.json");
  assertOwnedProfilePath(profile, file);
  assert(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink(), "Invalid runtime activation marker");
  const marker = JSON.parse(readFileSync(file, "utf8"));
  assert(["desktop-tf2-preserve-steam-sdk-v1", "desktop-valve-preserve-steam-sdk-v1"].every((id) => marker.desktopPatches?.includes(id)), "The active runtime must include both SDK patches");
  return { active, marker };
}

export function findTf2InstallOperation(state) {
  const jobs = ["alphagsm.jobHistory", "alphagsm.pendingJobs.v1"].flatMap((key) => {
    try { const value = JSON.parse(state?.[key] ?? "[]"); return Array.isArray(value) ? value : []; } catch { return []; }
  }).filter((job) => job?.serverId === "tf2-acceptance" && job.target?.transport === "local"
    && ["create", "setup"].includes(job.command) && job.install?.moduleId === "teamfortress2"
    && typeof job.id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(job.id)
    && Number.isSafeInteger(job.startedAt) && job.startedAt >= 0).sort((a, b) => b.startedAt - a.startedAt);
  assert(jobs.length, "The original local TF2 installation job could not be verified");
  return { jobId: jobs[0].id, operationStartedAt: jobs[0].startedAt };
}

export function assertTf2Installed(report) {
  assert(report?.serverId === "tf2-acceptance" && report.moduleId === "teamfortress2"
    && report.registration === "registered" && report.payloadStatus === "installed"
    && ["completed", "interrupted", "failed"].includes(report.operationStatus), "Native inspection did not verify a complete TF2 installation");
}

export function isTestOwnedSdkLink(file, state, profile) {
  if (state?.kind !== "link") return false;
  try {
    const target = path.resolve(path.dirname(file), state.target);
    assertOwnedProfilePath(profile, target);
    return true;
  } catch { return false; }
}

export async function reserveTcpPorts(count) {
  const listeners = [];
  const release = async () => Promise.all(listeners.map((listener) => new Promise((resolve) => listener.close(resolve))));
  try {
    for (let index = 0; index < count; index++) {
      const listener = net.createServer();
      listeners.push(listener);
      await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
    }
    return { ports: listeners.map((listener) => listener.address().port), release };
  } catch (error) { await release(); throw error; }
}

export function monitorDriver(child) {
  let failure;
  child.once("error", (error) => { failure = new Error("The test driver could not start", { cause: error }); });
  child.once("exit", (code, signal) => { failure = new Error(`The test driver exited (${signal ?? code})`); });
  return () => {
    if (failure) throw failure;
    assert(child.exitCode === null && child.signalCode === null, `The test driver exited (${child.signalCode ?? child.exitCode})`);
  };
}

export async function waitForDriverReady(checkDriver, port) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    checkDriver();
    let ready = false;
    try { ready = (await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1000) })).ok; } catch {}
    checkDriver();
    if (ready) return;
    await delay(200);
  }
  throw new Error("The owned test driver did not become ready");
}

export function assertOwnedDesktopProfile(report, expected) {
  for (const [actual, wanted] of [
    [report?.systemConfig?.path, expected.config],
    [report?.userConfig?.path, expected.userConfig],
    [report?.serverDataPath, expected.conf],
  ]) assert(typeof actual === "string" && path.resolve(actual) === path.resolve(wanted), "Native discovery does not match the owned test profile");
}

export function assertRuntimeStopped({ running, endpointPresent, queryReply }) {
  assert.equal(running, false, "Runtime shutdown was not confirmed");
  assert.equal(endpointPresent, false, "Runtime shutdown left a supervisor endpoint");
  assert.equal(queryReply, null, "Runtime shutdown left a responding game server");
}

export async function withVerifiedCleanup({ run, cleanup, report }) {
  let evidence;
  let journeyError;
  let cleanupError;
  try { evidence = await run(); } catch (error) { journeyError = error; }
  try { await cleanup({ journeyPassed: !journeyError }); } catch (error) { cleanupError = error; }
  if (journeyError && cleanupError) throw new AggregateError([journeyError, cleanupError], "Acceptance journey and cleanup both failed");
  if (journeyError) throw journeyError;
  if (cleanupError) throw cleanupError;
  return report(evidence);
}
