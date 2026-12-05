// Opt-in acceptance test. Downloads a real dedicated server into a disposable
// directory and starts it on an ephemeral port. It never changes HOME.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote } from "webdriverio";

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
  env.APPDATA = path.join(temp, "config");
  env.LOCALAPPDATA = path.join(temp, "local-data");
  delete env.GDK_BACKEND;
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
const connect = async () => {
  const session = await remote({ hostname: "127.0.0.1", port: 4447, logLevel: "error",
    capabilities: { "tauri:options": { application: binary } } });
  await session.waitUntil(() => session.execute(() => Boolean(window.__TAURI_INTERNALS__)), { timeout: 30000 });
  return session;
};
const invoke = (command, args) => browser.executeAsync((name, values, done) => {
  window.__TAURI_INTERNALS__.invoke(name, values).then(done).catch((error) => done({ error: String(error) }));
}, command, args);

function probeTerraria() {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const version = Buffer.from("Terraria0");
    const packet = Buffer.alloc(4 + version.length);
    packet.writeUInt16LE(packet.length); packet[2] = 1; packet[3] = version.length; version.copy(packet, 4);
    let response = Buffer.alloc(0);
    socket.setTimeout(3000, () => socket.destroy(new Error("Terraria protocol probe timed out")));
    socket.on("connect", () => socket.write(packet));
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (response.length < 3) return;
      const length = response.readUInt16LE();
      if (length < 3 || response.length > 65535) return socket.destroy(new Error("Invalid Terraria response"));
      if (response.length < length) return;
      const responseType = response[2];
      socket.end();
      if ([2, 3, 37].includes(responseType)) resolve(responseType);
      else reject(new Error(`Unexpected Terraria response type ${responseType}`));
    });
    socket.on("end", () => { if (response.length < 3) reject(new Error("Incomplete Terraria response")); });
  });
}

try {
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
  assert(existsSync(path.join(managed, ".runtime-current")), "GUI preparation did not activate the private runtime");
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
  const directoryInput = await browser.$('//label[contains(.,"Installation folder")]/input');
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
  assert.equal(definition.dir, gameDir, "Game setup escaped the selected installation folder");
  assert.equal(Number(definition.port), port);
  assert(existsSync(path.join(gameDir, definition.exe_name)), "Real executable was not installed");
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
  let responseType;
  await browser.waitUntil(async () => { try { responseType = await probeTerraria(); return true; } catch { return false; } },
    { timeout: 360000, interval: 1500, timeoutMsg: "Downloaded Terraria server did not answer its native protocol" });
  const join = await browser.$("button=Continue to joining");
  await join.waitForDisplayed({ timeout: 30000 });
  await join.click();
  await browser.$("button=Check connection").click();
  await browser.waitUntil(async () => (await browser.$("body").getText()).includes(`127.0.0.1:${port}`), { timeout: 20000 });
  assert(existsSync(path.join(gameDir, "Worlds", definition.world)), "Explicit first start did not create the configured world");
  await browser.$("button=Stop").click();
  await browser.waitUntil(async () => { try { await probeTerraria(); return false; } catch { return true; } },
    { timeout: 30000, interval: 500, timeoutMsg: "The temporary server did not stop" });
  const ordinaryStart = await browser.$("button=Start");
  await ordinaryStart.waitForEnabled({ timeout: 20000 });
  await ordinaryStart.click();
  await browser.waitUntil(async () => { try { await probeTerraria(); return true; } catch { return false; } },
    { timeout: 90000, interval: 1500, timeoutMsg: "Ordinary Start did not reopen the existing world" });
  await browser.deleteSession();
  browser = await connect();
  const server = await browser.$('a*=LAN adventure');
  await server.waitForDisplayed({ timeout: 20000 });
  await server.click();
  await browser.$("button=Check connection").waitForDisplayed({ timeout: 20000 });
  await browser.$("button=Check connection").click();
  await browser.waitUntil(async () => (await browser.$("body").getText()).includes(`127.0.0.1:${port}`), { timeout: 20000 });
  await probeTerraria();
  const completedDefinition = JSON.parse(readFileSync(path.join(conf, "lan-adventure.json"), "utf8"));
  assert.equal(completedDefinition.worldname, "Weekend world");
  assert.equal(Number(completedDefinition.worldsize), 1);
  const activeRuntime = path.join(managed, "runtimes", readFileSync(path.join(managed, ".runtime-current"), "utf8").trim());
  const activation = JSON.parse(readFileSync(path.join(activeRuntime, ".desktop-runtime.json"), "utf8"));
  const evidence = { result: "PASS", platform: `${process.platform}-${process.arch}`, game: definition.module,
    gameVersion: definition.version, backend: "subprocess", endpoint: `127.0.0.1:${port}`, responseType,
    runtimeVersion: activation.version, runtimeSha256: activation.sha256, desktopPatches: activation.desktopPatches,
    worldName: completedDefinition.worldname, worldSize: Number(completedDefinition.worldsize),
    checks: ["GUI private runtime setup with empty PATH", "real game download", "guided world creation", "native protocol response", "stop and reopen existing world", "app reopen"] };
  console.log(JSON.stringify(evidence));
  if (process.env.ALPHAGSM_REAL_GAME_EVIDENCE) writeFileSync(process.env.ALPHAGSM_REAL_GAME_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
} catch (error) {
  console.error(error);
  if (browser) {
    console.error("GUI failure state:", (await browser.$("body").getText()).slice(0, 10000));
    console.error("Setup inspection:", await invoke("inspect_local_setup", { moduleId: "terraria.vanilla" }));
    await browser.saveScreenshot(path.join(os.tmpdir(), "alphagsm-real-game-gui-failure.png"));
  }
  throw error;
} finally {
  if (browser) {
    if (started) console.log("Temporary server stop:", await invoke("run_local_server_command", { serverId: "lan-adventure", command: "stop" }));
    await browser.deleteSession();
  }
  try {
    if (windows) spawnSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/taskkill.exe"), ["/pid", String(driverProcess.pid), "/T", "/F"]);
    else process.kill(-driverProcess.pid, "SIGTERM");
  } catch {}
  if (process.env.ALPHAGSM_KEEP_REAL_TEST === "1") console.log("Retained isolated acceptance files:", temp);
  else rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
