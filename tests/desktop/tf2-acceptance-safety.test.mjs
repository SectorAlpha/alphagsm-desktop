import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import net from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assertOwnedDesktopProfile, assertRuntimeStopped, monitorDriver, reserveTcpPorts, waitForDriverReady, withVerifiedCleanup } from "./tf2-acceptance-safety.mjs";
import { TF2_PROFILE_MARKER, validateTf2ResumeProfile, assertOwnedProfilePath, readTf2Activation, findTf2InstallOperation, assertTf2Installed, isTestOwnedSdkLink } from "./tf2-acceptance-safety.mjs";
import { requireTf2ProcessPatches } from "./tf2-acceptance-safety.mjs";

test("game startup requires all SDK and process-console patches after tools update", () => {
  const desktopPatches = ["desktop-tf2-preserve-steam-sdk-v1", "desktop-valve-preserve-steam-sdk-v1",
    "desktop-process-launch-hook-v1", "desktop-source-process-console-v1", "desktop-tf2-process-console-v1", "desktop-valve-process-console-v1"];
  assert.doesNotThrow(() => requireTf2ProcessPatches({ desktopPatches }));
  for (const omitted of desktopPatches) assert.throws(() => requireTf2ProcessPatches({ desktopPatches: desktopPatches.filter((id) => id !== omitted) }), /process.console patches/i);
});

function profileFixture(work) {
  const base = mkdtempSync(path.join(os.tmpdir(), "tf2-resume-contract-"));
  const root = path.join(base, "acceptance");
  const profile = path.join(root, "tf2-fixture");
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, ".tf2-acceptance-profile.json"), JSON.stringify(TF2_PROFILE_MARKER));
  try { return work({ base, root, profile }); }
  finally { rmSync(base, { recursive: true, force: true }); }
}

test("resume accepts only a marked real directory directly under its owned root", () => profileFixture(({ base, root, profile }) => {
  assert.equal(validateTf2ResumeProfile(root, profile), profile);
  const external = path.join(base, "tf2-outside");
  mkdirSync(external);
  writeFileSync(path.join(external, ".tf2-acceptance-profile.json"), JSON.stringify(TF2_PROFILE_MARKER));
  assert.throws(() => validateTf2ResumeProfile(root, external), /owned acceptance root/i);
  const alias = path.join(root, "tf2-alias");
  symlinkSync(external, alias, "dir");
  assert.throws(() => validateTf2ResumeProfile(root, alias), /owned acceptance root/i);
}));

test("resume rejects missing, foreign and symlinked ownership markers", () => profileFixture(({ base, root, profile }) => {
  const marker = path.join(profile, ".tf2-acceptance-profile.json");
  for (const content of [{}, { ...TF2_PROFILE_MARKER, moduleId: "another-game" }]) {
    writeFileSync(marker, JSON.stringify(content));
    assert.throws(() => validateTf2ResumeProfile(root, profile), /ownership marker/i);
  }
  rmSync(marker);
  assert.throws(() => validateTf2ResumeProfile(root, profile), /ownership marker/i);
  const foreign = path.join(base, "foreign-marker.json");
  writeFileSync(foreign, JSON.stringify(TF2_PROFILE_MARKER));
  symlinkSync(foreign, marker);
  assert.throws(() => validateTf2ResumeProfile(root, profile), /ownership marker/i);
}));

test("mutable profile paths cannot escape through nested symlinks", () => profileFixture(({ base, profile }) => {
  const outside = path.join(base, "other-profile");
  mkdirSync(outside);
  symlinkSync(outside, path.join(profile, "redirect"), "dir");
  assert.throws(() => assertOwnedProfilePath(profile, path.join(profile, "redirect/new.conf")), /owned profile/i);
  assert.doesNotThrow(() => assertOwnedProfilePath(profile, path.join(profile, "new/nested.conf")));
}));

test("resume requires a safely activated runtime with both SDK patches", () => profileFixture(({ profile }) => {
  const managed = path.join(profile, "managed");
  const active = path.join(managed, "runtimes/abc123");
  mkdirSync(active, { recursive: true });
  writeFileSync(path.join(managed, ".runtime-current"), "abc123\n");
  const marker = { desktopPatches: ["desktop-tf2-preserve-steam-sdk-v1", "desktop-valve-preserve-steam-sdk-v1"] };
  writeFileSync(path.join(active, ".desktop-runtime.json"), JSON.stringify(marker));
  assert.equal(readTf2Activation(profile, managed).active, active);
  writeFileSync(path.join(managed, ".runtime-current"), "../../other");
  assert.throws(() => readTf2Activation(profile, managed), /activation/i);
  writeFileSync(path.join(managed, ".runtime-current"), "abc123");
  writeFileSync(path.join(active, ".desktop-runtime.json"), JSON.stringify({ desktopPatches: [] }));
  assert.throws(() => readTf2Activation(profile, managed), /SDK patches/i);
}));

test("resume uses the original local installation job and requires native completion", () => {
  const job = { id: "job-install-1", command: "create", serverId: "tf2-acceptance", startedAt: 123, target: { transport: "local" }, install: { moduleId: "teamfortress2" } };
  assert.deepEqual(findTf2InstallOperation({ "alphagsm.jobHistory": JSON.stringify([job]) }), { jobId: job.id, operationStartedAt: 123 });
  assert.throws(() => findTf2InstallOperation({ "alphagsm.jobHistory": JSON.stringify([{ ...job, target: { transport: "ssh" } }]) }), /installation job/i);
  const report = { serverId: "tf2-acceptance", moduleId: "teamfortress2", registration: "registered", payloadStatus: "installed", operationStatus: "interrupted" };
  assert.doesNotThrow(() => assertTf2Installed(report));
  for (const changed of [{ payloadStatus: "unknown" }, { operationStatus: "active" }, { moduleId: "another-game" }]) {
    assert.throws(() => assertTf2Installed({ ...report, ...changed }), /complete TF2 installation/i);
  }
});

test("prior SDK links into this marked profile are owned; other SDK entries remain protected", () => profileFixture(({ base, profile }) => {
  const sdk = path.join(base, "sdk/steamclient.so");
  assert.equal(isTestOwnedSdkLink(sdk, { kind: "link", target: path.join(profile, "steamcmd/linux64/steamclient.so") }, profile), true);
  assert.equal(isTestOwnedSdkLink(sdk, { kind: "link", target: path.join(base, "another/steamclient.so") }, profile), false);
  assert.equal(isTestOwnedSdkLink(sdk, { kind: "file", hash: "original" }, profile), false);
}));

test("driver ports remain exclusively reserved until released", async () => {
  const reserved = await reserveTcpPorts(2);
  assert.equal(new Set(reserved.ports).size, 2);
  try {
    for (const port of reserved.ports) {
      const competing = net.createServer();
      await assert.rejects(new Promise((resolve, reject) => {
        competing.once("error", reject);
        competing.listen(port, "127.0.0.1", () => competing.close(resolve));
      }), { code: "EADDRINUSE" });
    }
  } finally { await reserved.release(); }
});

test("a dead driver cannot borrow another listener's ready status", async () => {
  const listener = http.createServer((_request, response) => response.end("{}"));
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const child = spawn(process.execPath, ["-e", "process.exit(17)"], { stdio: "ignore" });
  const checkDriver = monitorDriver(child);
  await once(child, "close");
  try {
    await assert.rejects(waitForDriverReady(checkDriver, listener.address().port), /driver.*17/i);
  } finally { await new Promise((resolve) => listener.close(resolve)); }
});

test("an alive driver can complete the readiness check", async () => {
  const listener = http.createServer((_request, response) => response.end("{}"));
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const checkDriver = monitorDriver(child);
  try { await waitForDriverReady(checkDriver, listener.address().port); }
  finally {
    child.kill();
    await once(child, "close");
    listener.closeAllConnections();
    await new Promise((resolve) => listener.close(resolve));
  }
});

test("driver spawn errors are retained without an unhandled child error", async () => {
  const child = spawn(`${process.execPath}.missing-test-driver`, [], { stdio: "ignore" });
  const checkDriver = monitorDriver(child);
  await new Promise((resolve) => child.once("close", resolve));
  assert.throws(checkDriver, /driver could not start/i);
});

test("native discovery must match all owned config and server-data paths", () => {
  const expected = { config: "/owned/system.conf", userConfig: "/owned/user.conf", conf: "/owned/servers" };
  const report = { systemConfig: { path: expected.config }, userConfig: { path: expected.userConfig }, serverDataPath: expected.conf };
  assert.doesNotThrow(() => assertOwnedDesktopProfile(report, expected));
  for (const wrong of [
    { ...report, systemConfig: { path: "/another/system.conf" } },
    { ...report, userConfig: { path: "/another/user.conf" } },
    { ...report, serverDataPath: "/another/servers" },
    { error: "Discovery failed" },
  ]) assert.throws(() => assertOwnedDesktopProfile(wrong, expected), /owned test profile/i);
});

test("terminal cleanup requires a stopped runtime, retired endpoint and no query response", () => {
  assert.doesNotThrow(() => assertRuntimeStopped({ running: false, endpointPresent: false, queryReply: null }));
  for (const state of [
    { running: true, endpointPresent: false, queryReply: null },
    { running: undefined, endpointPresent: false, queryReply: null },
    { running: false, endpointPresent: true, queryReply: null },
    { running: false, endpointPresent: false, queryReply: { appid: 440 } },
  ]) assert.throws(() => assertRuntimeStopped(state), /shutdown/i);
});

test("PASS is reported only after verified cleanup", async () => {
  const events = [];
  await withVerifiedCleanup({
    run: async () => { events.push("journey"); return { result: "PASS" }; },
    cleanup: async () => { events.push("verified cleanup"); },
    report: () => events.push("reported PASS"),
  });
  assert.deepEqual(events, ["journey", "verified cleanup", "reported PASS"]);
});

test("a failed journey still checks cleanup and SDK invariants", async () => {
  const failure = new Error("Provider failed");
  let checked = false;
  let reported = false;
  await assert.rejects(withVerifiedCleanup({
    run: async () => { throw failure; },
    cleanup: async () => { checked = true; },
    report: () => { reported = true; },
  }), (error) => error === failure);
  assert.equal(checked, true);
  assert.equal(reported, false);
});

test("failed shutdown or SDK verification prevents PASS", async () => {
  let reported = false;
  await assert.rejects(withVerifiedCleanup({
    run: async () => ({ result: "PASS" }),
    cleanup: async () => { throw new Error("SDK invariant failed"); },
    report: () => { reported = true; },
  }), /SDK invariant failed/);
  assert.equal(reported, false);
});

test("journey and cleanup failures are both retained", async () => {
  const journey = new Error("Download failed");
  const cleanup = new Error("Shutdown failed");
  await assert.rejects(withVerifiedCleanup({
    run: async () => { throw journey; },
    cleanup: async () => { throw cleanup; },
    report: () => assert.fail("Failed acceptance must not report PASS"),
  }), (error) => error instanceof AggregateError && error.errors.includes(journey) && error.errors.includes(cleanup));
});
