// Opt-in acceptance test. Downloads a real dedicated server into a disposable
// directory and starts it on an ephemeral port. It never changes HOME.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote } from "webdriverio";
import { probeWindowsStartup } from "./windows-startup-probe.mjs";
import { assertEmbeddedDesktopSession, isVerifiedEmbeddedSession } from "./embedded-session-guard.mjs";
import { runReleasedCore } from "./tf2-acceptance-safety.mjs";
import { waitForRetainedWindowsProfile } from "./windows-profile-readiness.mjs";

assert.equal(process.env.ALPHAGSM_REAL_GAME_TEST, "1", "Set ALPHAGSM_REAL_GAME_TEST=1 to authorize this real game download.");
assert(["linux", "win32"].includes(process.platform), "This acceptance test currently supports Linux and Windows.");
const windows = process.platform === "win32";
const root = fileURLToPath(new URL("../../", import.meta.url));
const binary = process.env.ALPHAGSM_DESKTOP_BINARY ?? path.join(root, `src-tauri/target/debug/alphagsm-desktop${windows ? ".exe" : ""}`);
const driver = process.env.TAURI_DRIVER_PATH ?? path.join(os.homedir(), `.cargo/bin/tauri-driver${windows ? ".exe" : ""}`);
const nativeDriver = windows ? process.env.MSEDGEDRIVER_PATH : process.env.WEBKIT_WEBDRIVER_PATH ?? "/usr/bin/WebKitWebDriver";
assert(existsSync(binary) && existsSync(nativeDriver), "Build the desktop app and provide WebKitWebDriver first.");
const temp = mkdtempSync(path.join(os.tmpdir(), "alphagsm-real-game-gui-"));
const data = path.join(temp, "game-data");
const conf = path.join(data, "conf");
const managed = windows ? path.join(temp, "local-data/AlphaGSMDesktop/AlphaGSM") : path.join(temp, "app-data/alphagsm-desktop/AlphaGSM");
const gameDir = path.join(data, "servers/lan-adventure");
for (const directory of [managed, conf, path.join(temp, "empty-bin")]) mkdirSync(directory, { recursive: true });
const config = path.join(managed, "alphagsm.conf");
writeFileSync(config, `[core]\nalphagsm_path=${data}\nuserconf=${path.join(temp, "user")}\n[server]\ndatapath=${conf}\n[downloader]\ntarget_path=${path.join(data, "downloads")}\ndb_path=${path.join(data, "downloads.txt")}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n`);
const env = { ...process.env, PATH: path.join(temp, "empty-bin"),
  ALPHAGSM_CONFIG_LOCATION: config,
  ALPHAGSM_USERCONFIG_LOCATION: path.join(temp, "user/alphagsm.conf"),
  XDG_CONFIG_HOME: path.join(temp, "config"), XDG_DATA_HOME: path.join(temp, "app-data"),
  XDG_CACHE_HOME: path.join(temp, "cache"), GDK_BACKEND: "x11" };
if (windows) {
  env.TAURI_WEBVIEW_AUTOMATION = "true";
  env.APPDATA = path.join(temp, "config");
  env.LOCALAPPDATA = path.join(temp, "local-data");
  delete env.GDK_BACKEND;
  env.WEBVIEW2_USER_DATA_FOLDER = path.join(temp, "webview");
}
for (const key of Object.keys(env)) if (key.startsWith("SNAP") || ["LD_LIBRARY_PATH", "GIO_MODULE_DIR", "PYTHONHOME", "PYTHONPATH"].includes(key)) delete env[key];
const reservation = net.createServer();
await new Promise((resolve, reject) => reservation.listen(0, "127.0.0.1", resolve).once("error", reject));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const driverProcess = spawn(driver, ["--native-driver", nativeDriver, "--port", "4447", "--native-port", "4449"],
  { cwd: temp, env, detached: !windows, stdio: ["ignore", "pipe", "pipe"] });
driverProcess.stdout.on("data", (chunk) => process.stdout.write(chunk));
driverProcess.stderr.on("data", (chunk) => process.stderr.write(chunk));
let browser;
let started = false;
let windowsPrerequisite = null;
let windowsProfileReadiness = null;
const connect = async () => {
  const webviewOptions = windows ? {
    userDataFolder: path.join(temp, "webview"),
    ...(env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER ? { browserExecutableFolder: env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER } : {}),
    ...(env.ALPHAGSM_WINDOWS_WEBVIEW_EVIDENCE ? { additionalBrowserArguments: ["enable-logging", "log-level=0", `log-file=${path.join(env.ALPHAGSM_WINDOWS_WEBVIEW_EVIDENCE, "webview2.log")}`] } : {}),
  } : undefined;
  const session = await remote({ hostname: "127.0.0.1", port: 4447, logLevel: "error",
    connectionRetryCount: 0, connectionRetryTimeout: 90000,
    capabilities: { "tauri:options": { application: binary, ...(webviewOptions ? { webviewOptions } : {}) } } });
  await assertEmbeddedDesktopSession(session);
  return session;
};
const invoke = (command, args) => browser.executeAsync((name, values, done) => {
  window.__TAURI_INTERNALS__.invoke(name, values).then(done).catch((error) => done({ error: String(error) }));
}, command, args);

function launchedGame() {
  const directory = path.join(data, "logs");
  if (!existsSync(directory)) return null;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(".session-")) continue;
    const request = path.join(directory, entry.name, "request.json");
    if (!existsSync(request)) continue;
    const record = JSON.parse(readFileSync(request, "utf8"));
    if (record.name !== "lan-adventure" || !existsSync(record.log)) continue;
    const fd = openSync(record.log, "r");
    try {
      const size = fstatSync(fd).size;
      const buffer = Buffer.alloc(Math.min(size, 65536));
      readSync(fd, buffer, 0, buffer.length, size - buffer.length);
      return { command: record.command, inputEncoding: record.input_encoding ?? "utf-8", log: buffer.toString("utf8") };
    } finally { closeSync(fd); }
  }
  return null;
}

function recordWorldImportDiagnostics() {
  const pointer = path.join(managed, ".runtime-current");
  const probe = path.join(root, "tests/desktop/first-world-import-probe.py");
  if (!existsSync(pointer) || !existsSync(probe)) return;
  const version = readFileSync(pointer, "utf8").trim();
  assert(/^[a-f0-9-]+$/.test(version), "Invalid owned test runtime activation");
  const active = path.join(managed, "runtimes", version);
  const activation = JSON.parse(readFileSync(path.join(active, ".desktop-runtime.json"), "utf8"));
  if (activation.schemaVersion === 2) {
    const variants = [["capabilities"], ["game-requirements", "terraria.vanilla"], ["first-start", "inspect", "lan-adventure"]].map((operation) => {
      const answer = runReleasedCore(temp, active, activation, ["desktop", ...operation], env, 30000);
      let payload; try { payload = JSON.parse(answer.stdout); } catch {}
      return { operation: operation[0], exitCode: answer.status, result: {
        result: answer.status === 0 && payload ? "passed" : "unavailable",
        ...(payload?.protocolVersion === 1 ? { protocolVersion: 1 } : {}),
        ...(payload?.moduleId === "terraria.vanilla" ? { moduleId: "terraria.vanilla" } : {}),
        ...(["missing", "present", "unknown"].includes(payload?.worldState) ? { worldState: payload.worldState } : {}),
      } };
    });
    const diagnostics = { mode: "released-cli", variants };
    if (process.env.ALPHAGSM_REAL_GAME_EVIDENCE) writeFileSync(`${process.env.ALPHAGSM_REAL_GAME_EVIDENCE}.imports.json`, `${JSON.stringify(diagnostics, null, 2)}\n`);
    console.log("Isolated world API diagnostics:", JSON.stringify(diagnostics));
    return;
  }
  const python = path.join(active, windows ? "python/python.exe" : "python/bin/python3");
  const variants = ["original", "private-python"].map((pathMode) => {
    const probeEnv = { ...env };
    if (pathMode === "private-python") probeEnv.PATH = [path.dirname(python), env.PATH].filter(Boolean).join(path.delimiter);
    const answer = spawnSync(python, ["-I", "-B", probe, active, config, env.ALPHAGSM_USERCONFIG_LOCATION],
      { env: probeEnv, encoding: "utf8", timeout: 10000, maxBuffer: 8192 });
    let result;
    try { result = JSON.parse(answer.stdout); } catch { result = { result: "No structured import diagnostics" }; }
    // Never include stderr or arbitrary exception text from imported modules.
    return { pathMode, exitCode: answer.status, result };
  });
  if (process.env.ALPHAGSM_REAL_GAME_EVIDENCE) writeFileSync(`${process.env.ALPHAGSM_REAL_GAME_EVIDENCE}.imports.json`, `${JSON.stringify({ variants }, null, 2)}\n`);
  console.log("Isolated world import diagnostics:", JSON.stringify({ variants }));
}

function recordWindowsWorldState() {
  if (!windows) return;
  const pointer = path.join(managed, ".runtime-current");
  if (!existsSync(pointer)) return;
  const version = readFileSync(pointer, "utf8").trim();
  assert(/^[a-f0-9-]+$/.test(version), "Invalid owned test runtime activation");
  const active = path.join(managed, "runtimes", version);
  const activation = JSON.parse(readFileSync(path.join(active, ".desktop-runtime.json"), "utf8"));
  if (activation.schemaVersion === 2) {
    const connection = runReleasedCore(temp, active, activation, ["desktop", "connection", "lan-adventure"], env, 30000);
    const world = runReleasedCore(temp, active, activation, ["desktop", "first-start", "inspect", "lan-adventure"], env, 30000);
    let observedConnection, observedWorld;
    try { observedConnection = JSON.parse(connection.stdout); observedWorld = JSON.parse(world.stdout); } catch {}
    const result = { result: connection.status === 0 && world.status === 0 ? "captured" : "unavailable", observer: "released-cli",
      running: typeof observedConnection?.running === "boolean" ? observedConnection.running : null,
      worldState: ["missing", "present", "unknown"].includes(observedWorld?.worldState) ? observedWorld.worldState : "unknown",
      canCreateWorld: observedWorld?.canCreateWorld === true };
    if (process.env.ALPHAGSM_REAL_GAME_EVIDENCE) writeFileSync(`${process.env.ALPHAGSM_REAL_GAME_EVIDENCE}.world-state.json`, `${JSON.stringify(result, null, 2)}\n`);
    console.log("Isolated Windows world state:", JSON.stringify(result));
    return;
  }
  const answer = spawnSync(path.join(active, "python/python.exe"), ["-I", "-B",
    path.join(root, "tests/desktop/windows-world-state-probe.py"), temp, active, config,
    env.ALPHAGSM_USERCONFIG_LOCATION, "lan-adventure"],
    { env, encoding: "utf8", timeout: 30000, maxBuffer: 65536 });
  const result = JSON.parse(answer.stdout);
  assert.equal(answer.status, 0, "The guarded Windows world-state probe could not finish");
  if (process.env.ALPHAGSM_REAL_GAME_EVIDENCE) writeFileSync(`${process.env.ALPHAGSM_REAL_GAME_EVIDENCE}.world-state.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.log("Isolated Windows world state:", JSON.stringify(result));
}

async function waitForRuntime(status, timeout = 30000) {
  await browser.waitUntil(async () => (await invoke("inspect_local_server_connection", { serverId: "lan-adventure" })).runtimeStatus === status,
    { timeout, interval: 1000, timeoutMsg: `The temporary game runtime was not verified ${status}` });
}

try {
  if (windows) {
    try { await probeWindowsStartup(binary, env, temp); }
    catch (error) { console.error("Windows startup diagnostics could not finish:", error); }
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if ((await fetch("http://127.0.0.1:4447/status")).ok) break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  browser = await connect();
  await browser.execute(() => {
    localStorage.clear(); history.replaceState(null, "", "/setup?game=terraria.vanilla");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  const prepare = await browser.$("button=Set up this computer");
  await prepare.waitForDisplayed({ timeout: 20000 });
  assert(!existsSync(path.join(managed, ".runtime-current")), "Acceptance profile unexpectedly had a runtime");
  await prepare.click();
  const continueLink = await browser.$("a=Continue with selected game");
  await continueLink.waitForDisplayed({ timeout: 150000 });
  console.log("GUI prepared the private runtime.");
  assert(existsSync(path.join(managed, ".runtime-current")), "GUI preparation did not activate the private runtime");
  if (windows) {
    windowsPrerequisite = await invoke("inspect_windows_terraria_setup", { moduleId: "terraria.vanilla" });
    assert.equal(windowsPrerequisite.applicable, true, "The Windows game prerequisite was not inspected");
    assert.equal(windowsPrerequisite.prerequisiteId, "terraria-windows");
    assert.equal(windowsPrerequisite.status, "ready", "Prepare the verified Microsoft x86 runtime before this CI game journey");
    console.log("Native game support inspection verified the x86 Windows prerequisite.");
  }
  await continueLink.click();
  const name = await browser.$('//label[contains(.,"Server name")]/input');
  await name.waitForDisplayed({ timeout: 20000 });
  await name.setValue("LAN adventure");
  const options = await browser.$("summary=Game setup options");
  await options.waitForDisplayed({ timeout: 15000 });
  await options.click();
  const portInput = await browser.$('//label[contains(.,"Game port")]/input');
  await portInput.waitForDisplayed({ timeout: 15000 });
  await portInput.setValue(String(port));
  const folderOverride = await browser.$('//label[contains(.,"Use a different folder for this server")]/input[@type="checkbox"]');
  await folderOverride.waitForDisplayed({ timeout: 15000 });
  await folderOverride.click();
  const directoryInput = await browser.$('//label[span[normalize-space()="Server installation folder"]]/input');
  await directoryInput.waitForDisplayed({ timeout: 15000 });
  await directoryInput.setValue(gameDir);
  await browser.$("button=Download & set up").waitForEnabled({ timeout: 15000 });
  await browser.$("button=Download & set up").click();
  let installationFailed = false;
  await browser.waitUntil(async () => {
    installationFailed = (await browser.$("body").getText()).toLowerCase().includes("install failed");
    return installationFailed || await browser.$("a=Start & join").isDisplayed();
  }, { timeout: 300000, timeoutMsg: "The real game installation did not finish" });
  assert(!installationFailed, "The real game installation failed. See GUI diagnostics below.");
  const definition = JSON.parse(readFileSync(path.join(conf, "lan-adventure.json"), "utf8"));
  // Use native resolution to expand Windows 8.3 aliases such as RUNNER~1,
  // matching Python's Path.resolve(); Node's JS realpath preserves the alias.
  assert.equal(realpathSync.native(definition.dir), realpathSync.native(gameDir), "Game setup escaped the selected installation folder");
  assert.equal(Number(definition.port), port);
  assert(existsSync(path.join(gameDir, definition.exe_name)), "Real executable was not installed");
  console.log("GUI downloaded and installed the real dedicated server.");
  await browser.$("a=Start & join").click();
  const worldSetup = await browser.$("button=Set up world");
  await worldSetup.waitForDisplayed({ timeout: 20000 });
  await worldSetup.waitForEnabled({ timeout: 10000 });
  await worldSetup.click();
  const worldName = await browser.$('//label[contains(.,"World name")]/input');
  await worldName.setValue("Weekend world");
  await browser.$('//label[contains(.,"World size")]/select').selectByAttribute("value", "1");
  await browser.$("button=Review world").click();
  await browser.saveScreenshot(process.env.ALPHAGSM_REAL_GAME_EVIDENCE ? `${process.env.ALPHAGSM_REAL_GAME_EVIDENCE}.world.png` : path.join(os.tmpdir(), "alphagsm-real-world-review.png"));
  await browser.$("button=Create world & start").click();
  started = true;
  const join = await browser.$("button=Continue to joining");
  let worldFailed = false;
  await browser.waitUntil(async () => {
    worldFailed = await browser.$(".first-world-dialog .job-entry-failed").isExisting();
    return worldFailed || await join.isDisplayed();
  }, { timeout: 360000, interval: 1000, timeoutMsg: "The real world was not saved and started within the test budget" });
  assert(!worldFailed, "The guided world job failed. Inspect its fixed failure phase and isolated import diagnostics.");
  console.log("GUI created and saved the selected world.");
  await join.click();
  await browser.$("button=Check connection").click();
  await browser.waitUntil(async () => (await browser.$("body").getText()).includes(`127.0.0.1:${port}`), { timeout: 20000 });
  assert(existsSync(path.join(gameDir, "Worlds", definition.world)), "Explicit first start did not create the configured world");
  assert(readFileSync(path.join(gameDir, "Worlds", definition.world)).length > 0, "The saved world is empty");
  await waitForRuntime("running");
  assert(launchedGame()?.command.includes("-noupnp"), "Local hosting did not disable automatic port forwarding");
  const consoleInputEncoding = launchedGame()?.inputEncoding;
  assert.equal(consoleInputEncoding, windows ? "utf-16-le" : "utf-8", "World setup selected the wrong game console input encoding");
  await browser.$("button=Stop").click();
  await waitForRuntime("stopped");
  const ordinaryStart = await browser.$("button=Start");
  await ordinaryStart.waitForEnabled({ timeout: 20000 });
  await ordinaryStart.click();
  await waitForRuntime("running");
  await browser.waitUntil(() => {
    const game = launchedGame();
    return Boolean(game && game.log.includes(`Listening on port ${port}`) && game.log.includes("Server started"));
  }, { timeout: 90000, interval: 1000, timeoutMsg: "Ordinary Start did not reopen the saved world" });
  assert(!launchedGame().command.includes("-autocreate"), "Ordinary Start attempted to recreate the saved world");
  assert.equal(launchedGame().inputEncoding, consoleInputEncoding, "Ordinary Start changed the game's console input encoding");
  console.log("Ordinary Start reopened the existing world.");
  await browser.deleteSession();
  if (windows) {
    windowsProfileReadiness = await waitForRetainedWindowsProfile({ profileRoot: temp,
      userDataFolder: path.join(temp, "webview"), applicationPath: binary });
    console.log("Retained Windows profile is ready for app reopen:", JSON.stringify(windowsProfileReadiness));
  }
  browser = await connect();
  const server = await browser.$('a*=LAN adventure');
  await server.waitForDisplayed({ timeout: 20000 });
  await server.click();
  await browser.$("button=Check connection").waitForDisplayed({ timeout: 20000 });
  await browser.$("button=Check connection").click();
  await browser.waitUntil(async () => (await browser.$("body").getText()).includes(`127.0.0.1:${port}`), { timeout: 20000 });
  await waitForRuntime("running");
  const completedDefinition = JSON.parse(readFileSync(path.join(conf, "lan-adventure.json"), "utf8"));
  assert.equal(completedDefinition.worldname, "Weekend world");
  assert.equal(Number(completedDefinition.worldsize), 1);
  const stopped = await invoke("run_local_server_command", { serverId: "lan-adventure", command: "stop" });
  assert.equal(stopped.success, true, "Final game shutdown failed");
  await waitForRuntime("stopped");
  assert(!readdirSync(path.join(data, "logs")).some((entry) => entry.startsWith(".session-")
    && existsSync(path.join(data, "logs", entry, "endpoint.json"))), "Final shutdown left a runtime endpoint");
  started = false;
  const activeRuntime = path.join(managed, "runtimes", readFileSync(path.join(managed, ".runtime-current"), "utf8").trim());
  const activation = JSON.parse(readFileSync(path.join(activeRuntime, ".desktop-runtime.json"), "utf8"));
  const evidence = { result: "PASS", platform: `${process.platform}-${process.arch}`, game: definition.module,
    gameVersion: definition.version, backend: "subprocess", endpoint: `127.0.0.1:${port}`,
    clientJoinVerified: false, networkReachabilityVerified: false, shutdownVerified: true,
    consoleInputEncoding,
    ...(windowsPrerequisite ? { windowsPrerequisite } : {}),
    ...(windowsProfileReadiness ? { windowsProfileReadiness } : {}),
    runtimeVersion: activation.version, runtimeSha256: activation.sha256, coreIdentity: activation.alphaGsm ?? null, desktopPatches: activation.desktopPatches,
    worldName: completedDefinition.worldname, worldSize: Number(completedDefinition.worldsize),
    checks: ["GUI private runtime setup with empty PATH", "real game download", "guided world creation and save", "runtime running and selected port in startup log", "automatic port forwarding disabled", "stop and reopen existing world", "app reopen", "verified final shutdown"] };
  console.log(JSON.stringify(evidence));
  if (process.env.ALPHAGSM_REAL_GAME_EVIDENCE) writeFileSync(process.env.ALPHAGSM_REAL_GAME_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
} catch (error) {
  console.error(error);
  try { recordWindowsWorldState(); }
  catch { console.error("The isolated Windows world-state diagnostics could not finish."); }
  try { recordWorldImportDiagnostics(); }
  catch { console.error("The isolated world import diagnostics could not finish."); }
  if (isVerifiedEmbeddedSession(browser)) {
    try {
      // The acceptance profile is isolated and contains only this test server.
      // Collapsed <details> hide job output from WebDriver's body.getText().
      const jobs = await browser.execute(() => {
        const records = JSON.parse(localStorage.getItem("alphagsm.jobHistory") ?? "[]");
        return records.filter((job) => job.serverId === "lan-adventure").slice(0, 4).map((job) => ({
          id: job.id, command: job.command, status: job.status, exitCode: job.exitCode,
          error: job.error,
        }));
      });
      // Persisted history deliberately strips raw lines. The native collector
      // retains them even after a failed process exits.
      for (const job of jobs) {
        const state = await invoke("get_local_job_state", { jobId: job.id }).catch(() => null);
        job.rawLines = (state?.lines ?? []).slice(-80).map((line) => line.slice(0, 2048));
      }
      console.error("Isolated game job diagnostics:", JSON.stringify(jobs));
      if (process.env.ALPHAGSM_REAL_GAME_EVIDENCE) writeFileSync(`${process.env.ALPHAGSM_REAL_GAME_EVIDENCE}.jobs.json`, `${JSON.stringify(jobs, null, 2)}\n`);
      console.error("GUI failure state:", (await browser.$("body").getText()).slice(0, 10000));
      console.error("Setup inspection:", await invoke("inspect_local_setup", { moduleId: "terraria.vanilla" }));
      await browser.saveScreenshot(process.env.ALPHAGSM_REAL_GAME_EVIDENCE ? `${process.env.ALPHAGSM_REAL_GAME_EVIDENCE}.failure.png` : path.join(os.tmpdir(), "alphagsm-real-game-gui-failure.png"));
    } catch { console.error("The failed desktop session could not provide GUI diagnostics."); }
  }
  throw error;
} finally {
  if (browser) {
    try { if (started && isVerifiedEmbeddedSession(browser)) console.log("Temporary server stop:", await invoke("run_local_server_command", { serverId: "lan-adventure", command: "stop" })); } catch {}
    try { await browser.deleteSession(); } catch {}
  }
  if (started && existsSync(path.join(managed, ".runtime-current"))) {
    const active = path.join(managed, "runtimes", readFileSync(path.join(managed, ".runtime-current"), "utf8").trim());
    spawnSync(path.join(active, `bin/alphagsm${windows ? ".exe" : ""}`), ["lan-adventure", "stop"], { env, timeout: 30000, stdio: "ignore" });
  }
  try {
    if (windows) spawnSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/taskkill.exe"), ["/pid", String(driverProcess.pid), "/T", "/F"]);
    else process.kill(-driverProcess.pid, "SIGTERM");
  } catch {}
  if (process.env.ALPHAGSM_KEEP_REAL_TEST === "1") console.log("Retained isolated acceptance files:", temp);
  else rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
