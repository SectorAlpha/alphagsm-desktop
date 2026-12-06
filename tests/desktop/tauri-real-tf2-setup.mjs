// Opt-in real SteamCMD/TF2 acceptance. All server data lives in an owned
// directory; HOME is unchanged and existing Steam SDK entries are preserved.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, rmdirSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote } from "webdriverio";
import { prepareLinuxDesktopApplication } from "./linux-package-fixture.mjs";

assert.equal(process.env.ALPHAGSM_REAL_TF2_TEST, "1", "Set ALPHAGSM_REAL_TF2_TEST=1 to authorize a real TF2 dedicated-server download.");
assert.equal(process.platform, "linux", "The current AlphaGSM TF2 installer requires Linux.");
const root = fileURLToPath(new URL("../../", import.meta.url));
const sourceBinary = process.env.ALPHAGSM_DESKTOP_BINARY ?? path.join(root, "src-tauri/target/debug/alphagsm-desktop");
const driver = process.env.TAURI_DRIVER_PATH ?? path.join(os.homedir(), ".cargo/bin/tauri-driver");
const nativeDriver = process.env.WEBKIT_WEBDRIVER_PATH ?? "/usr/bin/WebKitWebDriver";
assert(existsSync(sourceBinary) && existsSync(nativeDriver) && existsSync(driver), "Build the desktop app and provide its native WebDriver first.");
const directory = process.env.ALPHAGSM_GAME_TEST_ROOT ?? path.join(root, ".game-acceptance");
mkdirSync(directory, { recursive: true, mode: 0o700 });
const space = statfsSync(directory);
assert(space.bavail * space.bsize > 40 * 1024 ** 3, "This opt-in acceptance test reserves 40 GiB free space for the game and test runtime; this is not a publisher size declaration.");
const temp = mkdtempSync(path.join(directory, "tf2-"));
const binary = prepareLinuxDesktopApplication(sourceBinary, temp, process.env.ALPHAGSM_DESKTOP_DEB).application;
const data = path.join(temp, "game-data");
const conf = path.join(data, "conf");
const managed = path.join(temp, "app-data/alphagsm-desktop/AlphaGSM");
const gameDir = path.join(data, "servers/tf2-acceptance");
const steamcmd = path.join(temp, "steamcmd");
for (const folder of [managed, conf]) mkdirSync(folder, { recursive: true });
const config = path.join(managed, "alphagsm.conf");
writeFileSync(config, `[core]\nalphagsm_path=${data}\nuserconf=${path.join(temp, "user")}\n[server]\ndatapath=${conf}\n[downloader]\ntarget_path=${path.join(data, "downloads")}\ndb_path=${path.join(data, "downloads.txt")}\n[downloader.steamcmd]\nsteamcmd_path=${steamcmd}\nsteamcmd_scripts=${path.join(temp, "steamcmd-scripts")}\n[runtime]\nbackend=process\n[process]\nbackend=subprocess\n`);
const env = { ...process.env, ALPHAGSM_CONFIG_LOCATION: config,
  ALPHAGSM_USERCONFIG_LOCATION: path.join(temp, "user/alphagsm.conf"),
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
  return { folder, file, folderExisted: existsSync(folder), before: sdkState(file) };
});
const reservation = net.createServer();
await new Promise((resolve, reject) => reservation.listen(0, "127.0.0.1", resolve).once("error", reject));
const port = reservation.address().port;
assert(port <= 65530, "The selected base port leaves no room for declared TF2 port offsets; rerun.");
await new Promise((resolve) => reservation.close(resolve));
const driverProcess = spawn(driver, ["--native-driver", nativeDriver, "--port", "4452", "--native-port", "4453"],
  { cwd: temp, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
driverProcess.stdout.on("data", (chunk) => process.stdout.write(chunk));
driverProcess.stderr.on("data", (chunk) => process.stderr.write(chunk));
let browser;
let started = false;
let passed = false;
const invoke = (command, args) => browser.executeAsync((name, values, done) => {
  window.__TAURI_INTERNALS__.invoke(name, values).then(done).catch((error) => done({ error: String(error) }));
}, command, args);
const connect = async () => {
  const session = await remote({ hostname: "127.0.0.1", port: 4452, logLevel: "error", connectionRetryCount: 0,
    capabilities: { "tauri:options": { application: binary } } });
  await session.waitUntil(() => session.execute(() => Boolean(window.__TAURI_INTERNALS__)), { timeout: 30000 });
  return session;
};
function activeRuntime() {
  return path.join(managed, "runtimes", readFileSync(path.join(managed, ".runtime-current"), "utf8").trim());
}
function query() {
  const active = activeRuntime();
  const answer = spawnSync(path.join(active, "python/bin/python3"), ["-I", "-B", "-c", `import json,sys
sys.path.insert(0,sys.argv[1])
from utils.query import a2s_info,parse_a2s_info
print(json.dumps(parse_a2s_info(a2s_info('127.0.0.1',int(sys.argv[2]),timeout=2))))
`, path.join(active, "src"), String(port)], { env, encoding: "utf8", timeout: 6000, maxBuffer: 65536 });
  if (answer.status !== 0) return null;
  try { return JSON.parse(answer.stdout); } catch { return null; }
}
async function ready() {
  let result;
  await browser.waitUntil(async () => {
    result = query();
    return result?.name === "AlphaGSM TF2 acceptance" && result?.folder === "tf" && result?.map === "cp_dustbowl";
  }, { timeout: 180000, interval: 2000, timeoutMsg: "The real TF2 server did not answer its selected game port with the configured map and name" });
  assert.equal(result.appid, 440);
  return result;
}
async function runtimeStatus(status) {
  await browser.waitUntil(async () => (await invoke("inspect_local_server_connection", { serverId: "tf2-acceptance" })).runtimeStatus === status,
    { timeout: 30000, interval: 1000 });
}

try {
  for (let attempt = 0; attempt < 50; attempt++) {
    try { if ((await fetch("http://127.0.0.1:4452/status")).ok) break; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  browser = await connect();
  await browser.execute(() => { localStorage.clear(); history.replaceState(null, "", "/setup?game=teamfortress2"); window.dispatchEvent(new PopStateEvent("popstate")); });
  const prepare = await browser.$("button=Set up this computer");
  await prepare.waitForDisplayed({ timeout: 20000 });
  await prepare.click();
  await browser.$("a=Continue with selected game").waitForDisplayed({ timeout: 150000 });
  const activation = JSON.parse(readFileSync(path.join(activeRuntime(), ".desktop-runtime.json"), "utf8"));
  assert(activation.desktopPatches.includes("desktop-tf2-preserve-steam-sdk-v1"), "The test must preserve existing TF2 Steam SDK files.");
  assert(activation.desktopPatches.includes("desktop-valve-preserve-steam-sdk-v1"), "The test must preserve existing shared Valve Steam SDK files.");
  await browser.$("a=Continue with selected game").click();
  const name = await browser.$('//label[contains(.,"Server name")]/input');
  await name.waitForDisplayed({ timeout: 20000 });
  await name.setValue("TF2 acceptance");
  await browser.$("summary=Game setup options").click();
  await browser.$('//label[contains(.,"Game port")]/input').setValue(String(port));
  await browser.$('//label[contains(.,"Installation folder")]/input').setValue(gameDir);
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
  const definition = JSON.parse(readFileSync(path.join(conf, "tf2-acceptance.json"), "utf8"));
  assert.equal(path.resolve(definition.dir), gameDir);
  assert.equal(Number(definition.port), port);
  assert(existsSync(path.join(gameDir, definition.exe_name)), "TF2's selected executable is missing after installation.");
  const settings = await invoke("read_local_server_settings_command", { serverId: "tf2-acceptance" });
  for (const [storageKey, value] of [["servername", "AlphaGSM TF2 acceptance"], ["rconpassword", randomBytes(24).toString("hex")], ["serverpassword", randomBytes(16).toString("hex")]]) {
    const field = settings.settings?.find((item) => item.storageKey === storageKey);
    assert(field, `TF2 does not declare the expected ${storageKey} setting`);
    const changed = await invoke("write_local_server_setting_command", { serverId: "tf2-acceptance", key: field.canonicalKey, value });
    assert.equal(changed.success, true, "A declared TF2 setting could not be saved.");
  }
  // Only this owned test server's configuration is changed. It stays LAN-only
  // and uses fresh test secrets rather than the module's example password.
  appendFileSync(path.join(gameDir, "tf/cfg/server.cfg"), "\nsv_lan 1\n");
  console.log("GUI completed TF2 installation and saved its declared server settings.");
  await browser.$("a=Start & join").click();
  const start = await browser.$("button=Start");
  await start.waitForEnabled({ timeout: 20000 });
  await start.click(); started = true;
  const info = await ready();
  await runtimeStatus("running");
  await browser.$("button=Check connection").click();
  await browser.waitUntil(async () => (await browser.$("body").getText()).includes(`127.0.0.1:${port}`), { timeout: 20000 });
  await browser.$("button=Stop").click();
  await runtimeStatus("stopped");
  await browser.$("button=Start").waitForEnabled({ timeout: 20000 });
  await browser.$("button=Start").click();
  await ready();
  await browser.deleteSession();
  browser = await connect();
  const server = await browser.$("a*=TF2 acceptance");
  await server.waitForDisplayed({ timeout: 20000 });
  await server.click();
  await runtimeStatus("running");
  await ready();
  const evidence = { result: "PASS", platform: "linux-x64", game: "teamfortress2", steamAppId: 232250,
    backend: "subprocess", endpoint: `127.0.0.1:${port}`, query: info,
    runtimeSha256: activation.sha256, desktopPatches: activation.desktopPatches,
    clientJoinVerified: false, lanOrPublicReachabilityVerified: false,
    checks: ["GUI private runtime preparation", "real anonymous SteamCMD download", "GUI server settings", "map loaded and local A2S_INFO response", "stop and restart", "app reopen", "existing Steam SDK entries preserved"] };
  for (const item of sdk) if (item.before) assert.deepEqual(sdkState(item.file), item.before, "An existing Steam SDK entry changed during the test.");
  if (process.env.ALPHAGSM_TF2_EVIDENCE) writeFileSync(process.env.ALPHAGSM_TF2_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify(evidence));
  passed = true;
} catch (error) {
  console.error(error);
  if (browser) {
    console.error("TF2 GUI failure state:", (await browser.$("body").getText()).slice(0, 12000));
    await browser.saveScreenshot(process.env.ALPHAGSM_TF2_EVIDENCE ? `${process.env.ALPHAGSM_TF2_EVIDENCE}.failure.png` : path.join(temp, "failure.png"));
  }
  throw error;
} finally {
  if (browser) {
    try { if (started) await invoke("run_local_server_command", { serverId: "tf2-acceptance", command: "stop" }); } catch {}
    try { await browser.deleteSession(); } catch {}
  }
  if (started && existsSync(path.join(managed, ".runtime-current"))) {
    spawnSync(path.join(activeRuntime(), "bin/alphagsm"), ["tf2-acceptance", "stop"], { env, timeout: 30000, stdio: "ignore" });
  }
  try { process.kill(-driverProcess.pid, "SIGTERM"); } catch {}
  const logDirectory = path.join(data, "logs");
  const runtimeMayRemain = existsSync(logDirectory) && readdirSync(logDirectory).some((entry) =>
    entry.startsWith(".session-") && existsSync(path.join(logDirectory, entry, "endpoint.json")));
  if (!runtimeMayRemain) for (const item of sdk) {
    const current = sdkState(item.file);
    if (!item.before && current?.kind === "link" && path.resolve(path.dirname(item.file), current.target).startsWith(`${steamcmd}${path.sep}`)) unlinkSync(item.file);
    if (!item.folderExisted) { try { rmdirSync(item.folder); } catch {} }
  }
  if (process.env.ALPHAGSM_KEEP_REAL_TEST === "1" || !passed || runtimeMayRemain) console.log("Retained isolated TF2 acceptance files:", temp);
  else rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
