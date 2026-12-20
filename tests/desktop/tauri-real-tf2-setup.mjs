// Opt-in real SteamCMD/TF2 acceptance. All server data lives in an owned
// directory; HOME is unchanged and existing Steam SDK entries are preserved.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, openSync, readSync, statSync, appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, rmdirSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote } from "webdriverio";
import { prepareLinuxDesktopApplication } from "./linux-package-fixture.mjs";
import { assertEmbeddedDesktopSession, isVerifiedEmbeddedSession } from "./embedded-session-guard.mjs";
import { assertOwnedDesktopProfile, assertRuntimeStopped, monitorDriver, reserveTcpPorts, waitForDriverReady, withVerifiedCleanup } from "./tf2-acceptance-safety.mjs";
import { runReleasedCore, queryOwnedTf2A2s, parseFreshSourceConsoleStatus } from "./tf2-acceptance-safety.mjs";
import { TF2_PROFILE_MARKER, validateTf2ResumeProfile, assertOwnedProfilePath, readTf2Activation, findTf2InstallOperation, assertTf2Installed, isTestOwnedSdkLink, requireTf2ProcessPatches } from "./tf2-acceptance-safety.mjs";

assert.equal(process.env.ALPHAGSM_REAL_TF2_TEST, "1", "Set ALPHAGSM_REAL_TF2_TEST=1 to authorize a real TF2 dedicated-server download.");
assert.equal(process.platform, "linux", "The current AlphaGSM TF2 installer requires Linux.");
const root = fileURLToPath(new URL("../../", import.meta.url));
const sourceBinary = process.env.ALPHAGSM_DESKTOP_BINARY ?? path.join(root, "src-tauri/target/debug/alphagsm-desktop");
const driver = process.env.TAURI_DRIVER_PATH ?? path.join(os.homedir(), ".cargo/bin/tauri-driver");
const nativeDriver = process.env.WEBKIT_WEBDRIVER_PATH ?? "/usr/bin/WebKitWebDriver";
assert(existsSync(sourceBinary) && existsSync(nativeDriver) && existsSync(driver), "Build the desktop app and provide its native WebDriver first.");
const directory = path.resolve(process.env.ALPHAGSM_GAME_TEST_ROOT ?? path.join(root, ".game-acceptance"));
const resuming = Boolean(process.env.ALPHAGSM_TF2_RESUME_DIRECTORY);
let temp;
if (resuming) {
  temp = validateTf2ResumeProfile(directory, path.resolve(process.env.ALPHAGSM_TF2_RESUME_DIRECTORY));
} else {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const space = statfsSync(directory);
  assert(space.bavail * space.bsize > 40 * 1024 ** 3, "This opt-in acceptance test reserves 40 GiB free space for the game and test runtime; this is not a publisher size declaration.");
  temp = mkdtempSync(path.join(directory, "tf2-"));
  writeFileSync(path.join(temp, ".tf2-acceptance-profile.json"), JSON.stringify(TF2_PROFILE_MARKER), { mode: 0o600, flag: "wx" });
}
const desktopScratch = mkdtempSync(path.join(temp, "desktop-"));
const binary = prepareLinuxDesktopApplication(sourceBinary, desktopScratch, process.env.ALPHAGSM_DESKTOP_DEB).application;
const data = path.join(temp, "game-data");
const conf = path.join(data, "conf");
const managed = path.join(temp, "app-data/alphagsm-desktop/AlphaGSM");
const gameDir = path.join(data, "servers/tf2-acceptance");
const steamcmd = path.join(temp, "steamcmd");
const config = path.join(managed, "alphagsm.conf");
const userConfig = path.join(temp, "user/alphagsm.conf");
const definitionPath = path.join(conf, "tf2-acceptance.json");
for (const location of [managed, conf, config, userConfig, gameDir, steamcmd, definitionPath,
  path.join(conf, ".provenance/tf2-acceptance.installation.json"), path.join(temp, "app-data")]) assertOwnedProfilePath(temp, location);
if (resuming) {
  assert(lstatSync(config).isFile(), "The marked profile has no existing server-software config");
  readTf2Activation(temp, managed);
} else {
  for (const folder of [managed, conf]) mkdirSync(folder, { recursive: true });
  writeFileSync(config, `[core]\nalphagsm_path=${data}\nuserconf=${path.join(temp, "user")}\n[server]\ndatapath=${conf}\n[downloader]\ntarget_path=${path.join(data, "downloads")}\ndb_path=${path.join(data, "downloads.txt")}\n[downloader.steamcmd]\nsteamcmd_path=${steamcmd}\nsteamcmd_scripts=${path.join(temp, "steamcmd-scripts")}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n`, { flag: "wx" });
}
const fileHash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const preservedToolsFiles = [config, userConfig, ...(resuming ? [definitionPath, path.join(conf, ".provenance/tf2-acceptance.installation.json")] : [])]
  .filter((file) => existsSync(file)).map((file) => ({ file, hash: fileHash(file) }));
function assertToolsPreservedProfile() {
  for (const item of preservedToolsFiles) assert.equal(fileHash(item.file), item.hash, "Updating server tools changed existing profile configuration or installation provenance");
}
const env = { ...process.env, ALPHAGSM_CONFIG_LOCATION: config,
  ALPHAGSM_USERCONFIG_LOCATION: userConfig,
  XDG_CONFIG_HOME: path.join(temp, "config"), XDG_DATA_HOME: path.join(temp, "app-data"),
  XDG_CACHE_HOME: path.join(temp, "cache"), GDK_BACKEND: "x11" };
for (const key of Object.keys(env)) if (key.startsWith("SNAP") || ["LD_LIBRARY_PATH", "GIO_MODULE_DIR", "PYTHONHOME", "PYTHONPATH"].includes(key)) delete env[key];

function sdkState(file) {
  let stat;
  try { stat = lstatSync(file); } catch (error) { if (error.code === "ENOENT") return null; throw error; }
  if (stat.isSymbolicLink()) return { kind: "link", target: readlinkSync(file) };
  if (stat.isFile()) return { kind: "file", hash: createHash("sha256").update(readFileSync(file)).digest("hex") };
  return { kind: "other", inode: stat.ino };
}
const sdk = ["32", "64"].map((bits) => {
  const folder = path.join(os.homedir(), `.steam/sdk${bits}`);
  const file = path.join(folder, "steamclient.so");
  const before = sdkState(file);
  return { folder, file, folderExisted: existsSync(folder), before, testOwnedBefore: isTestOwnedSdkLink(file, before, temp) };
});
let port;
if (resuming) {
  const definition = JSON.parse(readFileSync(definitionPath, "utf8"));
  assert.equal(definition.module, "teamfortress2");
  assert.equal(path.resolve(definition.dir), gameDir);
  port = Number(definition.port);
} else {
  const reservation = net.createServer();
  await new Promise((resolve, reject) => reservation.listen(0, "127.0.0.1", resolve).once("error", reject));
  port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
}
assert(Number.isInteger(port) && port > 0, "The owned TF2 definition does not declare a valid game port");
assert(port <= 65530, "The selected base port leaves no room for declared TF2 port offsets; rerun.");
const driverReservations = await reserveTcpPorts(2);
const [driverPort, nativePort] = driverReservations.ports;
await driverReservations.release();
const driverProcess = spawn(driver, ["--native-driver", nativeDriver, "--port", String(driverPort), "--native-port", String(nativePort)],
  { cwd: temp, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
const checkDriver = monitorDriver(driverProcess);
driverProcess.stdout.on("data", (chunk) => process.stdout.write(chunk));
driverProcess.stderr.on("data", (chunk) => process.stderr.write(chunk));
let browser;
let started = false;
let profileVerified = false;
let ownedRuntimeVerified = false;
const shutdownStopEvidence = [];
const invokeFor = (session, command, args) => session.executeAsync((name, values, done) => {
  window.__TAURI_INTERNALS__.invoke(name, values).then(done).catch((error) => done({ error: String(error) }));
}, command, args);
const invoke = (command, args) => invokeFor(browser, command, args);
const connect = async () => {
  checkDriver();
  const session = await remote({ hostname: "127.0.0.1", port: driverPort, logLevel: "error", connectionRetryCount: 0, connectionRetryTimeout: 90000,
    capabilities: { "tauri:options": { application: binary } } });
  try {
    await assertEmbeddedDesktopSession(session);
    checkDriver();
    const discovery = await invokeFor(session, "discover_local_environment");
    assertOwnedDesktopProfile(discovery, { config, userConfig, conf });
    profileVerified = true;
    return session;
  } catch (error) {
    try { await session.deleteSession(); } catch {}
    throw error;
  }
};
function activeRuntime() {
  return readTf2Activation(temp, managed).active;
}
function runtimeProbe(command) {
  const { active, marker } = readTf2Activation(temp, managed);
  if (marker.schemaVersion === 2 && command === "paths") {
    const answer = runReleasedCore(temp, active, marker, ["desktop", "capabilities"], env, 30000);
    assert.equal(answer.status, 0, "The owned packaged core capabilities probe failed");
    const capabilities = JSON.parse(answer.stdout);
    assert(capabilities.protocolVersion === 1 && capabilities.alphaGsmVersion === marker.version, "Packaged core identity differs from its activation");
    const sections = {};
    for (const file of [config, userConfig]) {
      let section = "";
      for (const raw of (existsSync(file) ? readFileSync(file, "utf8") : "").split(/\r?\n/)) {
        const line = raw.trim(); if (!line || /^[#;]/.test(line)) continue;
        const heading = line.match(/^\[([^\]]+)\]$/);
        if (heading) { section = heading[1].toLowerCase(); continue; }
        const item = line.match(/^([^=]+)=(.*)$/);
        if (item) sections[`${section}.${item[1].trim().toLowerCase()}`] = item[2].trim();
      }
    }
    return { observer: "explicit-profile-and-native-inventory", runtimeBackend: sections["runtime.backend"], processBackend: sections["process.backend"], paths: {
      data: sections["core.alphagsm_path"], conf: sections["server.datapath"], logs: sections["screen.screenlog_path"] ?? path.join(data, "logs"),
      steamcmd: sections["downloader.steamcmd.steamcmd_path"], steamcmdScripts: sections["downloader.steamcmd.steamcmd_scripts"],
      downloads: sections["downloader.target_path"], downloadDatabase: sections["downloader.db_path"],
    } };
  }
  assert(marker.schemaVersion !== 2, "Packaged core probes must use its native API or the selected live endpoint");
  assertOwnedProfilePath(temp, path.join(active, "python/bin/python3"));
  const probeStarted = performance.now();
  const answer = spawnSync(path.join(active, "python/bin/python3"), ["-I", "-B", path.join(root, "tests/desktop/tf2-runtime-probe.py"), command, active, "tf2-acceptance"],
    { env, encoding: "utf8", timeout: 10000, maxBuffer: 65536 });
  const failureMetadata = {
    code: answer.error?.code ?? null,
    signal: answer.signal,
    elapsedMs: Math.round(performance.now() - probeStarted),
    stdoutBytes: Buffer.byteLength(answer.stdout ?? ""),
    stderrBytes: Buffer.byteLength(answer.stderr ?? ""),
  };
  assert.equal(answer.status, 0, `The owned TF2 runtime probe could not run: ${JSON.stringify(failureMetadata)}`);
  return JSON.parse(answer.stdout);
}
async function verifyRuntimePaths() {
  if (readTf2Activation(temp, managed).marker.schemaVersion === 2) assertOwnedDesktopProfile(await invoke("discover_local_environment"), { config, userConfig, conf });
  const inspected = runtimeProbe("paths");
  const paths = inspected.paths;
  assert(["process", "subprocess"].includes(inspected.runtimeBackend) && inspected.processBackend === "subprocess", "The owned test runtime is not configured for subprocess management");
  for (const location of Object.values(paths)) {
    assert(typeof location === "string" && path.isAbsolute(location), "A runtime data path is not absolute");
    assertOwnedProfilePath(temp, location);
  }
  for (const [key, expected] of Object.entries({ data, conf, logs: path.join(data, "logs"), steamcmd })) {
    assert.equal(path.resolve(paths[key]), expected, "The configured runtime data roots do not match the owned profile");
  }
  ownedRuntimeVerified = true;
}
async function query() {
  if (readTf2Activation(temp, managed).marker.schemaVersion === 2) {
    const definition = JSON.parse(readFileSync(definitionPath, "utf8"));
    const host = !definition.bindaddress || definition.bindaddress === "0.0.0.0" ? "127.0.0.1" : definition.bindaddress;
    return queryOwnedTf2A2s(host, Number(definition.queryport ?? definition.port));
  }
  return runtimeProbe("query");
}
async function runtimeConsoleStatus() {
  const { active, marker } = readTf2Activation(temp, managed);
  if (marker.schemaVersion !== 2) return runtimeProbe("console");
  const logs = path.join(data, "logs");
  const request = readdirSync(logs).filter(name => name.startsWith(".session-") && existsSync(path.join(logs, name, "endpoint.json"))).map(name => {
    const file = path.join(logs, name, "request.json");
    assertOwnedProfilePath(temp, file);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
  }).find(value => value?.name === "tf2-acceptance");
  assert(request && typeof request.log === "string", "The selected TF2 process has no owned live log");
  assertOwnedProfilePath(temp, request.log);
  assert(lstatSync(request.log).isFile() && !lstatSync(request.log).isSymbolicLink(), "The live console log is not an owned regular file");
  const offset = statSync(request.log).size;
  const answer = runReleasedCore(temp, active, marker, ["tf2-acceptance", "send", "\nstatus\n"], env, 10000);
  assert.equal(answer.status, 0, "The packaged core could not send the live console status command");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const length = statSync(request.log).size - offset;
    assert(length >= 0 && length <= 65536, "The fresh console output rotated or exceeded its bound");
    const file = openSync(request.log, "r");
    let output;
    try { const bytes = Buffer.alloc(length); const read = readSync(file, bytes, 0, length, offset); output = bytes.subarray(0, read).toString("utf8"); }
    finally { closeSync(file); }
    const parsed = parseFreshSourceConsoleStatus(output);
    if (parsed) return parsed;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("The live TF2 console did not return a fresh complete status block");
}
async function ready() {
  let result;
  await browser.waitUntil(async () => {
    result = await query();
    return result?.info?.name === "AlphaGSM TF2 acceptance" && result?.info?.folder === "tf" && result?.info?.map === "cp_dustbowl";
  }, { timeout: 180000, interval: 2000, timeoutMsg: "The real TF2 server did not answer its selected game port with the configured map and name" });
  assert.equal(result.info.appid, 440);
  return result;
}
async function runtimeStatus(status) {
  await browser.waitUntil(async () => (await invoke("inspect_local_server_connection", { serverId: "tf2-acceptance" })).runtimeStatus === status,
    { timeout: 30000, interval: 1000 });
}
async function verifyInstalledPayload() {
  let operation;
  await browser.waitUntil(async () => {
    try { operation = findTf2InstallOperation(await invoke("load_guided_state")); return true; }
    catch { return false; }
  }, { timeout: 15000, interval: 200, timeoutMsg: "The original local TF2 installation job was not persisted" });
  const report = await invoke("inspect_local_server_installation", { serverId: "tf2-acceptance", ...operation });
  assertTf2Installed(report);
  if (readTf2Activation(temp, managed).marker.schemaVersion === 2) {
    for (const [location, kind] of [[path.join(steamcmd, "steamcmd.sh"), "file"], [path.join(temp, "steamcmd-scripts"), "directory"], [path.join(data, "downloads"), "directory"], [path.join(data, "downloads.txt"), "file"]]) {
      assertOwnedProfilePath(temp, location);
      const stat = lstatSync(location);
      assert(!stat.isSymbolicLink() && (kind === "file" ? stat.isFile() : stat.isDirectory()), "The packaged core did not create its tools and download records in the owned profile");
    }
  }
  return report;
}
async function refreshManagedTools() {
  const before = readTf2Activation(temp, managed).marker;
  await browser.execute(() => { history.replaceState(null, "", "/setup?game=teamfortress2"); window.dispatchEvent(new PopStateEvent("popstate")); });
  const inspected = await invoke("inspect_local_setup", { moduleId: "teamfortress2" });
  assert(typeof inspected.toolsUpdateAvailable === "boolean", "The desktop app could not inspect bundled server-tools updates");
  if (inspected.toolsUpdateAvailable) {
    const update = await browser.$("button=Update server tools");
    await update.waitForEnabled({ timeout: 20000 });
    await update.click();
    await browser.waitUntil(async () => {
      const current = readTf2Activation(temp, managed).marker;
      const checked = await invoke("inspect_local_setup", { moduleId: "teamfortress2" });
      return current.sha256 !== before.sha256 && checked.toolsUpdateAvailable === false;
    }, { timeout: 150000, interval: 500, timeoutMsg: "The GUI server-tools update did not activate and verify the new bundled runtime" });
  }
  const activation = readTf2Activation(temp, managed).marker;
  requireTf2ProcessPatches(activation, { profile: temp, active: activeRuntime() });
  assertToolsPreservedProfile();
  await verifyRuntimePaths();
  return { activation, updated: inspected.toolsUpdateAvailable, previousSha256: before.sha256 };
}
function assertConsoleStatus(status) {
  assert.equal(status.name, "AlphaGSM TF2 acceptance", "The real console did not report the configured server name");
  assert.equal(status.map, "cp_dustbowl", "The real console did not report the loaded map");
}

function hasRuntimeEndpoint() {
  const logs = path.join(data, "logs");
  return existsSync(logs) && readdirSync(logs).some((entry) =>
    entry.startsWith(".session-") && existsSync(path.join(logs, entry, "endpoint.json")));
}
function privateRuntimeRunning() {
  const { active, marker } = readTf2Activation(temp, managed);
  if (marker.schemaVersion === 2) {
    const result = runReleasedCore(temp, active, marker, ["desktop", "connection", "tf2-acceptance"], env, 10000);
    if (result.status !== 0) return undefined;
    try { const value = JSON.parse(result.stdout).running; return typeof value === "boolean" ? value : undefined; } catch { return undefined; }
  }
  const result = spawnSync(path.join(active, "python/bin/python3"), ["-I", "-B", path.join(active, "scripts/server_connection_helper.py"), "tf2-acceptance"],
    { env: { ...env, ALPHAGSM_ROOT: active }, encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] });
  if (result.status !== 0) return undefined;
  try { return JSON.parse(result.stdout).running; } catch { return undefined; }
}
async function stopDriver() {
  if (!driverProcess.pid) return;
  try { process.kill(-driverProcess.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  const exited = () => driverProcess.exitCode !== null || driverProcess.signalCode !== null;
  for (let attempt = 0; attempt < 30 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 100));
  if (!exited()) {
    try { process.kill(-driverProcess.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    for (let attempt = 0; attempt < 30 && !exited(); attempt++) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(exited(), "The owned test driver did not exit during cleanup");
}
async function cleanup({ journeyPassed }) {
  const errors = [];
  let shutdownVerified = false;
  // TF2's core Stop permits six 10-second polls before its forced fallback.
  // This cleanup bound includes that window; the journey's checks stay at 30s.
  const cleanupStopTimeoutMs = 75000;
  let guiStopSucceeded = false;
  if (started) {
    if (browser && profileVerified) {
      const began = performance.now();
      try {
        await browser.setTimeout({ script: cleanupStopTimeoutMs });
        const result = await invoke("run_local_server_command", { serverId: "tf2-acceptance", command: "stop" });
        guiStopSucceeded = result?.success === true;
        const observed = { route: "gui", elapsedMs: Math.round(performance.now() - began), success: guiStopSucceeded,
          forceFallbackUsed: (result?.stdout ?? "").split(/\r?\n/).includes("Killing Server") };
        shutdownStopEvidence.push(observed);
        console.log("TF2 cleanup GUI Stop:", JSON.stringify(observed));
      } catch (error) {
        errors.push(error);
        const observed = { route: "gui", elapsedMs: Math.round(performance.now() - began), errorName: error.name };
        shutdownStopEvidence.push(observed);
        console.log("TF2 cleanup GUI Stop:", JSON.stringify(observed));
      }
    }
    if (!guiStopSucceeded && existsSync(path.join(managed, ".runtime-current"))) {
      const began = performance.now();
      try {
        const result = spawnSync(path.join(activeRuntime(), "bin/alphagsm"), ["tf2-acceptance", "stop"], { env, timeout: cleanupStopTimeoutMs, encoding: "utf8", maxBuffer: 65536, stdio: ["ignore", "pipe", "pipe"] });
        if (result.error) errors.push(result.error);
        const observed = { route: "cli", elapsedMs: Math.round(performance.now() - began), exitCode: result.status,
          signal: result.signal, errorCode: result.error?.code ?? null,
          forceFallbackUsed: (result.stdout ?? "").split(/\r?\n/).includes("Killing Server") };
        shutdownStopEvidence.push(observed);
        console.log("TF2 cleanup CLI Stop:", JSON.stringify(observed));
      } catch (error) { errors.push(error); }
    }
  }
  if (browser) { try { await browser.deleteSession(); } catch {} }
  try { await stopDriver(); } catch (error) { errors.push(error); }
  try {
    if (started || (resuming && ownedRuntimeVerified)) {
      const deadline = Date.now() + 30000;
      let lastError;
      while (Date.now() < deadline) {
        try {
          assertRuntimeStopped({ running: privateRuntimeRunning(), endpointPresent: hasRuntimeEndpoint(), queryReply: (await query()).info });
          shutdownVerified = true;
          break;
        } catch (error) { lastError = error; }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!shutdownVerified) throw lastError ?? new Error("TF2 shutdown could not be verified");
    } else {
      assert(!hasRuntimeEndpoint(), "An unexpected game runtime remains after failed setup");
      shutdownVerified = true;
    }
  } catch (error) { errors.push(error); }
  // Check the original SDK entries after every outcome, including failed
  // provider downloads and starts. Cleanup cannot turn those failures into PASS.
  for (const item of sdk) if (item.before && !item.testOwnedBefore) {
    try { assert.deepEqual(sdkState(item.file), item.before, "An existing Steam SDK entry changed during the test."); }
    catch (error) { errors.push(error); }
  }
  if (shutdownVerified && ownedRuntimeVerified) for (const item of sdk) {
    try {
      const current = sdkState(item.file);
      if ((!item.before || item.testOwnedBefore) && isTestOwnedSdkLink(item.file, current, temp)) unlinkSync(item.file);
      if (!item.folderExisted) { try { rmdirSync(item.folder); } catch {} }
    } catch (error) { errors.push(error); }
  }
  if (resuming || process.env.ALPHAGSM_KEEP_REAL_TEST === "1" || !journeyPassed || errors.length || !shutdownVerified) console.log("Retained isolated TF2 acceptance files:", temp);
  else rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  if (errors.length) throw new AggregateError(errors, "TF2 cleanup or SDK preservation could not be verified");
}

await withVerifiedCleanup({ run: async () => {
  try {
    await waitForDriverReady(checkDriver, driverPort);
    browser = await connect();
    let activation;
    let toolsUpdate = null;
    if (!resuming) {
      await browser.execute(() => { localStorage.clear(); history.replaceState(null, "", "/setup?game=teamfortress2"); window.dispatchEvent(new PopStateEvent("popstate")); });
      const prepare = await browser.$("button=Set up this computer");
      await prepare.waitForDisplayed({ timeout: 20000 });
      await prepare.click();
      await browser.$("a=Continue with selected game").waitForDisplayed({ timeout: 150000 });
      activation = readTf2Activation(temp, managed).marker;
      await verifyRuntimePaths();
      await browser.$("a=Continue with selected game").click();
      const name = await browser.$('//label[contains(.,"Server name")]/input');
      await name.waitForDisplayed({ timeout: 20000 });
      await name.setValue("TF2 acceptance");
      await browser.$("summary=Game setup options").click();
      await browser.$('//label[contains(.,"Game port")]/input').setValue(String(port));
      const folderOverride = await browser.$('//label[contains(.,"Use a different folder for this server")]/input[@type="checkbox"]');
      await folderOverride.waitForDisplayed({ timeout: 15000 });
      await folderOverride.click();
      const directoryInput = await browser.$('//label[span[normalize-space()="Server installation folder"]]/input');
      await directoryInput.waitForDisplayed({ timeout: 15000 });
      await directoryInput.setValue(gameDir);
      await browser.$("button=Download & set up").waitForEnabled({ timeout: 20000 });
      await browser.$("button=Download & set up").click();
      console.log("GUI started the real anonymous SteamCMD TF2 download.");
      let failed = false;
      let lastHeartbeat = 0;
      await browser.waitUntil(async () => {
        const body = await browser.$("body").getText();
        failed = body.toLowerCase().includes("install failed");
        if (Date.now() - lastHeartbeat > 30000) { console.log("TF2 installation is still being tracked in the GUI."); lastHeartbeat = Date.now(); }
        return failed || await browser.$("a=Start & join").isDisplayed();
      }, { timeout: 1800000, interval: 2000, timeoutMsg: "The real TF2 download did not finish within the acceptance-test budget" });
      assert(!failed, "The real TF2 download failed; inspect the retained GUI job and provider output.");
    } else {
      activation = readTf2Activation(temp, managed).marker;
      await verifyRuntimePaths();
      toolsUpdate = await refreshManagedTools();
      activation = toolsUpdate.activation;
    }
    requireTf2ProcessPatches(activation, { profile: temp, active: activeRuntime() });
    assertToolsPreservedProfile();
    const installationReport = await verifyInstalledPayload();
    if (resuming) {
      await runtimeStatus("stopped");
      await browser.execute(() => { history.replaceState(null, "", "/servers/tf2-acceptance?source=local"); window.dispatchEvent(new PopStateEvent("popstate")); });
      console.log("Resumed the marked TF2 profile after native installation verification; no game download was requested.");
    }
    const definition = JSON.parse(readFileSync(path.join(conf, "tf2-acceptance.json"), "utf8"));
    assert.equal(path.resolve(definition.dir), gameDir);
    assert.equal(Number(definition.port), port);
    assertOwnedProfilePath(temp, path.join(gameDir, definition.exe_name));
    assert(existsSync(path.join(gameDir, definition.exe_name)), "TF2's selected executable is missing after installation.");
    const gameConfig = path.join(gameDir, "tf/cfg/server.cfg");
    assertOwnedProfilePath(temp, gameConfig);
    const settings = await invoke("read_local_server_settings_command", { serverId: "tf2-acceptance" });
    for (const [storageKey, value] of [["servername", "AlphaGSM TF2 acceptance"], ["rconpassword", randomBytes(24).toString("hex")], ["serverpassword", randomBytes(16).toString("hex")]]) {
      const field = settings.settings?.find((item) => item.storageKey === storageKey);
      assert(field, `TF2 does not declare the expected ${storageKey} setting`);
      const changed = await invoke("write_local_server_setting_command", { serverId: "tf2-acceptance", key: field.canonicalKey, value });
      assert.equal(changed.success, true, "A declared TF2 setting could not be saved.");
    }
    // Only this owned test server's configuration is changed. It stays LAN-only
    // and uses fresh test secrets rather than the module's example password.
    appendFileSync(gameConfig, "\nsv_lan 1\n");
    console.log("GUI completed TF2 installation; native bridge saved the declared server settings.");
    if (!resuming) await browser.$("a=Start & join").click();
    const start = await browser.$("button=Start");
    await start.waitForEnabled({ timeout: 20000 });
    started = true;
    await start.click();
    const info = await ready();
    console.log("The real TF2 server answered its declared A2S endpoint with the configured map and name.");
    await runtimeStatus("running");
    const connection = await invoke("inspect_local_server_connection", { serverId: "tf2-acceptance" });
    const uiJoinCandidate = connection.localAddress;
    assert(typeof uiJoinCandidate === "string" && uiJoinCandidate.endsWith(`:${port}`), "The UI did not declare this server's selected game port");
    await browser.$("button=Check connection").click();
    await browser.waitUntil(async () => (await browser.$("body").getText()).includes(uiJoinCandidate), { timeout: 20000 });
    const consoleStatus = await runtimeConsoleStatus();
    assertConsoleStatus(consoleStatus);
    console.log("Live console status confirmed the configured map and name.");
    await browser.$("button=Stop").click();
    await runtimeStatus("stopped");
    console.log("The GUI stopped the real TF2 server.");
    await browser.$("button=Start").waitForEnabled({ timeout: 20000 });
    await browser.$("button=Start").click();
    await ready();
    console.log("The GUI restarted TF2; reopening the desktop app.");
    await browser.deleteSession();
    browser = await connect();
    const reopenedInventory = await invoke("discover_local_environment");
    assert(!reopenedInventory.servers.some((entry) => entry.id.toLowerCase().endsWith(".secrets")), "The Library discovered a secret sidecar as a server");
    assert.equal(reopenedInventory.servers.find((entry) => entry.id === "tf2-acceptance")?.module, "teamfortress2", "The Library did not receive the installed game identity");
    const server = await browser.$("a*=TF2 acceptance");
    await server.waitForDisplayed({ timeout: 20000 });
    if (process.env.ALPHAGSM_TF2_EVIDENCE) await browser.saveScreenshot(`${process.env.ALPHAGSM_TF2_EVIDENCE}.library.png`);
    await server.click();
    await runtimeStatus("running");
    await ready();
    const consoleStatusAfterReopen = await runtimeConsoleStatus();
    assertConsoleStatus(consoleStatusAfterReopen);
    console.log("The reopened app found the running server, and live console status still responds.");
    const evidence = { result: "PASS", platform: `linux-${process.arch}`, game: "teamfortress2", steamAppId: 232250,
      backend: "subprocess", resumed: resuming, downloadPerformedThisRun: !resuming,
      uiJoinCandidate, observedQueryEndpoint: info.endpoint, query: info.info, installationReport,
      toolsUpdatedThisRun: toolsUpdate?.updated ?? false,
      previousRuntimeSha256: toolsUpdate?.previousSha256 ?? null,
      consoleStatus, consoleStatusAfterReopen,
      runtimeSha256: activation.sha256, coreIdentity: activation.alphaGsm ?? null, desktopPatches: activation.desktopPatches,
      clientJoinVerified: false, lanOrPublicReachabilityVerified: false,
      checks: [...(resuming ? ["native verification of an existing GUI installation"] : ["GUI private runtime preparation", "real anonymous SteamCMD download"]), ...(toolsUpdate?.updated ? ["GUI bundled server-tools update"] : []), "native bridge server settings", "map loaded and local A2S_INFO response", "live console status with configured name and map", "stop and restart", "app reopen and live console status", "existing Steam SDK entries preserved", "verified terminal shutdown"] };
    return evidence;
  } catch (error) {
    console.error(error);
    if (isVerifiedEmbeddedSession(browser)) {
      try {
        const checkpoint = await browser.executeAsync((done) => {
          window.__TAURI_INTERNALS__.invoke("load_guided_state").then((saved) => done({
            browserNames: localStorage.getItem("alphagsm.serverDisplayNames"),
            savedNames: saved["alphagsm.serverDisplayNames"],
            browserDraftPresent: localStorage.getItem("alphagsm.guidedSetupDrafts") !== null,
            savedDraftPresent: typeof saved["alphagsm.guidedSetupDrafts"] === "string",
          })).catch(() => done({ checkpointUnavailable: true }));
        });
        console.error("TF2 checkpoint restoration:", JSON.stringify(checkpoint));
        console.error("TF2 GUI failure state:", (await browser.$("body").getText()).slice(0, 12000));
        await browser.saveScreenshot(process.env.ALPHAGSM_TF2_EVIDENCE ? `${process.env.ALPHAGSM_TF2_EVIDENCE}.failure.png` : path.join(temp, "failure.png"));
      } catch (diagnosticError) { console.error("The failed desktop session could not provide GUI diagnostics:", diagnosticError.message); }
    }
    throw error;
  }
}, cleanup, report: (evidence) => {
  const verified = { ...evidence, shutdownVerified: true, sdkPreservationVerified: true, shutdownStopEvidence };
  if (process.env.ALPHAGSM_TF2_EVIDENCE) writeFileSync(process.env.ALPHAGSM_TF2_EVIDENCE, `${JSON.stringify(verified, null, 2)}\n`);
  console.log(JSON.stringify(verified));
} });
