import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import dgram from "node:dgram";
import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
export const TF2_PROFILE_MARKER = { schemaVersion: 1, purpose: "alphagsm-tf2-acceptance", serverId: "tf2-acceptance", moduleId: "teamfortress2" };
export function requireTf2ProcessPatches(marker, ownedRuntime) {
  if (marker?.schemaVersion === 2) {
    assert(ownedRuntime?.profile && ownedRuntime?.active, "Released runtime requires its owned identity receipt");
    verifyReleasedRuntime(ownedRuntime.profile, ownedRuntime.active, marker);
    return;
  }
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
  if (marker.schemaVersion === 2) verifyReleasedRuntime(profile, active, marker);
  else assert(["desktop-tf2-preserve-steam-sdk-v1", "desktop-valve-preserve-steam-sdk-v1"].every((id) => marker.desktopPatches?.includes(id)), "The active runtime must include both SDK patches");
  return { active, marker };
}

export function verifyReleasedRuntime(profile, active, marker) {
  assertOwnedProfilePath(profile, active);
  const target = `${{linux:"linux",darwin:"macos",win32:"windows"}[process.platform]}-${{x64:"x86_64",arm64:"aarch64"}[process.arch]}`;
  const identity = marker?.alphaGsm;
  assert(marker?.schemaVersion === 2 && marker.target === target && identity?.protocolVersion === 1
    && /^[a-f0-9]{64}$/.test(marker.sha256) && identity.sha256 === marker.sha256
    && /^[a-f0-9]{40}$/.test(identity.revision) && identity.version === marker.version
    && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(identity.version)
    && identity.asset === `alphagsm-${identity.version}-${target}.zip`, "Invalid released core identity or target");
  const recordPath = path.join(active, "release.json");
  assertOwnedProfilePath(profile, recordPath);
  assert(lstatSync(recordPath).isFile() && !lstatSync(recordPath).isSymbolicLink(), "Invalid released core identity record");
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  const relative = `bin/alphagsm${process.platform === "win32" ? ".exe" : ""}`;
  assert(record.schemaVersion === 1 && record.repository === "SectorAlpha/AlphaGSM"
    && record.version === identity.version && record.revision === identity.revision
    && record.target === target && record.protocolVersion === 1 && record.binary?.path === relative
    && record.sourceUrl === `https://github.com/SectorAlpha/AlphaGSM/tree/${identity.revision}`,
  "The released executable identity differs from its activation");
  const executable = path.join(active, relative);
  assertOwnedProfilePath(profile, executable);
  assert(lstatSync(executable).isFile() && !lstatSync(executable).isSymbolicLink(), "Invalid released executable identity");
  assert(/^[a-f0-9]{64}$/.test(record.binary.sha256)
    && createHash("sha256").update(readFileSync(executable)).digest("hex") === record.binary.sha256,
  "Released executable checksum differs from its identity record");
  return { executable, identity: { ...identity }, target };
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

export function binaryTf2QueryResult(payload, expectedPort) {
  assert(payload && ["a2s", "console", "tcp"].includes(payload.protocol), "Invalid TF2 query response protocol");
  assert.equal(Number(payload.port), expectedPort, "The query response used another server port");
  const endpoint = { port: expectedPort, protocol: "a2s", observer: "alphagsm info --json" };
  if (payload.protocol !== "a2s") return { endpoint, info: null };
  assert(payload.appid === 440 && payload.folder === "tf"
    && typeof payload.name === "string" && typeof payload.map === "string", "Invalid TF2 A2S identity");
  return { endpoint, info: payload };
}

export function parseFreshSourceConsoleStatus(text) {
  const blocks = text.split(/^\s*status\s*$/m);
  for (const block of blocks.reverse()) {
    const name = block.match(/^\s*hostname:\s*(.+)$/m)?.[1]?.trim();
    const map = block.match(/^\s*map\s*:\s*(\S+)/m)?.[1];
    const version = block.match(/^\s*version\s*:\s*(.+)$/m)?.[1];
    const players = block.match(/^\s*players\s*:\s*(\d+) humans, (\d+) bots \((\d+) max\)/m);
    if (name && map && version && players) {
      return {
        name,
        map,
        players: Number(players[1]),
        bots: Number(players[2]),
        max_players: Number(players[3]),
      };
    }
  }
  return null;
}

export function runReleasedCore(profile, active, marker, args, env, timeout = 15000) {
  const { executable } = verifyReleasedRuntime(profile, active, marker);
  return spawnSync(executable, args, {
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 65536,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function queryOwnedTf2A2s(host, port, timeoutMs = 2000) {
  assert(net.isIPv4(host) && Number.isInteger(port) && port > 0 && port < 65536, "Invalid owned A2S endpoint");
  const endpoint = { host, port, protocol: "a2s", observer: "direct-udp" };
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    let settled = false;
    const finish = (error, info = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      if (error) reject(error);
      else resolve({ endpoint, info });
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const request = Buffer.concat([
      Buffer.from("ffffffff", "hex"),
      Buffer.from("TSource Engine Query\0"),
    ]);
    let challenges = 0;
    socket.on("error", (error) => {
      const unavailable = ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN"];
      if (unavailable.includes(error.code)) finish(null);
      else finish(error);
    });
    socket.on("message", (message) => {
      try {
        assert(message.length >= 5 && message.readInt32LE(0) === -1, "Malformed or split A2S response");
        if (message[4] === 0x41) {
          assert(message.length === 9 && challenges++ < 2, "Invalid A2S challenge");
          socket.send(Buffer.concat([request, message.subarray(5)]));
          return;
        }
        assert(message[4] === 0x49 && message.length > 6, "Unexpected A2S response");
        let offset = 6;
        const string = () => {
          const end = message.indexOf(0, offset);
          assert(end >= offset, "Truncated A2S identity");
          const value = message.subarray(offset, end).toString("utf8");
          offset = end + 1;
          return value;
        };
        const name = string();
        const map = string();
        const folder = string();
        const game = string();
        assert(message.length >= offset + 5, "Truncated A2S player counts");
        const payload = {
          protocol: "a2s",
          port,
          name,
          map,
          folder,
          game,
          appid: message.readUInt16LE(offset),
          players: message[offset + 2],
          max_players: message[offset + 3],
          bots: message[offset + 4],
        };
        finish(null, binaryTf2QueryResult(payload, port).info);
      } catch (error) {
        finish(error);
      }
    });
    socket.connect(port, host, () => socket.send(request));
  });
}
