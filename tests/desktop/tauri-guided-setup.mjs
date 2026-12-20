import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote } from "webdriverio";
import { prepareLinuxDesktopApplication } from "./linux-package-fixture.mjs";
import { assertEmbeddedDesktopSession, isVerifiedEmbeddedSession } from "./embedded-session-guard.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const binary = process.env.ALPHAGSM_DESKTOP_BINARY ?? path.join(root, "src-tauri/target/debug/alphagsm-desktop");
const driver = process.env.TAURI_DRIVER_PATH ?? path.join(os.homedir(), ".cargo/bin/tauri-driver");
const nativeDriver = process.env.WEBKIT_WEBDRIVER_PATH ?? "/usr/bin/WebKitWebDriver";
assert(existsSync(binary), "Build the debug desktop app before running the setup harness.");
assert(existsSync(nativeDriver), "WEBKIT_WEBDRIVER_PATH must identify WebKitWebDriver.");

const temp = mkdtempSync(path.join(os.tmpdir(), "alphagsm-gui-setup-"));
const packagedApplication = prepareLinuxDesktopApplication(binary, temp, process.env.ALPHAGSM_DESKTOP_DEB);
if (packagedApplication.requirementsHelper) {
  console.log("Testing installed Linux package:", packagedApplication.application);
  console.log("Packaged game setup reader:", packagedApplication.requirementsHelper);
  console.log("Raw release game setup reader present:", existsSync(path.join(path.dirname(binary), "resources/scripts/game_requirements_helper.py")));
}
const runtime = path.join(temp, "runtime");
const bin = path.join(runtime, "bin");
const conf = path.join(temp, "data/conf");
for (const dir of [bin, conf, path.join(runtime, "src/server"), path.join(runtime, "src/core"), path.join(runtime, "src/utils"), path.join(runtime, "src/gamemodules")]) mkdirSync(dir, {recursive:true});
writeFileSync(path.join(runtime, "alphagsm.conf"), `[core]\nalphagsm_path=${path.join(temp, "data")}\nuserconf=${path.join(temp, "user.conf")}\n[server]\ndatapath=${conf}\n[downloader]\ndownloadpath=${path.join(temp, "downloads")}\n[runtime]\nbackend=docker\n`);
writeFileSync(path.join(runtime, "alphagsm.conf-template"), "# fixture marker");
// Model the source runtime seam used by the folder guard. The fixture still
// writes only a tiny test payload and never downloads or executes a real game.
writeFileSync(path.join(runtime, "src/core/__init__.py"), `from server.server import Server

def main(binary, args):
    assert args[1] == "setup"
    return Server(args[0]).setup()
`);
writeFileSync(path.join(runtime, "src/utils/__init__.py"), "");
writeFileSync(path.join(runtime, "src/utils/state_io.py"), `from contextlib import contextmanager
@contextmanager
def state_lock(filename):
    yield
`);
writeFileSync(path.join(runtime, "src/server/runtime.py"), `from pathlib import Path
import os

def validate_mount_path_identity(mounts):
    owned = Path(os.environ["FIXTURE_DATA"]).resolve()
    for mount in mounts:
        assert Path(mount["source"]).resolve().is_relative_to(owned), "Fixture folder escaped its owned root"
`);
writeFileSync(path.join(runtime, "src/server/server.py"), `import json, os, time
from pathlib import Path
from types import SimpleNamespace
DATAPATH = str(Path(os.environ["FIXTURE_DATA"], "conf"))
class ServerError(RuntimeError): pass
class Data(dict):
    def __init__(self, name):
        self.path = Path(DATAPATH, name + ".json")
        super().__init__(json.loads(self.path.read_text()))
    def save(self):
        self.path.write_text(json.dumps(self))
def configure(server, *args, **kwargs):
    return (), {}
class Server:
    def __init__(self, name):
        self.name = name
        self.data = Data(name)
        self.module = SimpleNamespace(configure=configure)
    def setup(self, *args, **kwargs):
        self.module.configure(self, *args, **kwargs)
        folder = Path(self.data["dir"])
        folder.mkdir(parents=True, exist_ok=True)
        print("Downloading...", flush=True)
        time.sleep(1)
        failed = Path(os.environ["FIXTURE_DATA"], "download-failed-once")
        if os.environ.get("FIXTURE_FAIL_CREATE") == "1" and not failed.exists():
            failed.touch()
            print("Fixture download interrupted after registration", flush=True)
            return 1
        print(" 50.0% 50 / 100", flush=True)
        (folder / "server.bin").write_text("sample dedicated server payload")
        print("Verifying files...", flush=True)
        print("Setup completed successfully.", flush=True)
        return 0
`);
writeFileSync(path.join(runtime, "src/server/__init__.py"), "");
writeFileSync(path.join(runtime, "src/server/module_catalog.py"), `class Catalog:
    canonical_modules = ("teamfortress2",)
    def resolve(self, name): return "teamfortress2" if name in ("tf2", "teamfortress2") else name
def load_default_module_catalog(): return Catalog()
`);
writeFileSync(path.join(runtime, "src/server/module_aliases.json"), '{"aliases":{"tf2":"teamfortress2"},"namespace_defaults":{}}');
writeFileSync(path.join(runtime, "src/gamemodules/teamfortress2.py"), `from types import SimpleNamespace
command_args = {"setup": SimpleNamespace(requiredarguments=(), optionalarguments=(), options=())}
def configure(server, ask): pass
def install(): pass
`);
const fixture = `#!/bin/sh
if [ "$1" = "--version" ]; then echo fixture; exit 0; fi
id="$1"
case "$2" in
create)
  echo "Preparing server"
  /bin/mkdir -p "$FIXTURE_DATA/conf" "$FIXTURE_DATA/servers/$id"
  printf '{"module":"teamfortress2","runtime":"docker","container_name":"fixture-game","port":27015,"queryport":27020,"exe_name":"server.bin","dir":"%s/servers/%s"}' "$FIXTURE_DATA" "$id" > "$FIXTURE_DATA/conf/$id.json"
  ;;
setup)
  exec /usr/bin/python3 -c 'import os,sys;sys.path.insert(0,os.environ["FIXTURE_SOURCE"]);from core import main;sys.exit(main(sys.argv[0],sys.argv[1:]))' "$id" setup
  ;;
start) /usr/bin/touch "$FIXTURE_DATA/running"; echo "Started server." ;;
status) echo "Use the runtime connection check." ;;
*) echo "Fixture operation completed." ;;
esac
`;
writeFileSync(path.join(bin, "alphagsm"), fixture);
chmodSync(path.join(bin, "alphagsm"), 0o755);
writeFileSync(path.join(bin, "docker"), `#!/bin/sh
if [ "$1" = "inspect" ]; then
  if [ -f "$FIXTURE_DATA/running" ]; then running=true; else running=false; fi
  printf '{"running":%s,"ports":{"27015/udp":[{"HostIp":"0.0.0.0","HostPort":"27016"}]},"networkMode":"bridge"}' "$running"
else echo '{"ServerVersion":"fixture"}'; fi
`);
chmodSync(path.join(bin, "docker"), 0o755);
const env = { ...process.env, PATH: `${bin}${path.delimiter}/usr/bin:/bin`,
  ALPHAGSM_CONFIG_LOCATION: path.join(runtime, "alphagsm.conf"),
  ALPHAGSM_USERCONFIG_LOCATION: path.join(temp, "user.conf"),
  FIXTURE_DATA: path.join(temp, "data"), FIXTURE_SOURCE: path.join(runtime, "src"), XDG_CONFIG_HOME: path.join(temp,"config"),
  XDG_DATA_HOME: path.join(temp,"app-data"), XDG_CACHE_HOME: path.join(temp,"cache") };
if (process.env.ALPHAGSM_GUI_FAIL_DOWNLOAD === "1") env.FIXTURE_FAIL_CREATE = "1";
for (const key of Object.keys(env)) if (key.startsWith("SNAP") || ["LD_LIBRARY_PATH","GIO_MODULE_DIR"].includes(key)) delete env[key];
const driverProcess = spawn(driver, ["--native-driver",nativeDriver,"--port","4446","--native-port","4448"], {cwd:temp,env,detached:process.platform !== "win32",stdio:["ignore","pipe","pipe"]});
driverProcess.stdout.on("data",(chunk)=>process.stdout.write(chunk));
driverProcess.stderr.on("data",(chunk)=>process.stderr.write(chunk));
let browser;
try {
  // Validate the owned fixture through the same interpreter/PATH before asking
  // the desktop bridge to load its declarations. This exposes an incomplete
  // system Python or fixture import problem without printing user configuration.
  const fixtureChoices = spawnSync("python3", ["-c", `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("fixture_game_requirements", sys.argv[1])
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
print(json.dumps(helper.inspect("teamfortress2")))
`, packagedApplication.requirementsHelper ?? path.join(root, "src-tauri/scripts/game_requirements_helper.py")], {
    env: { ...env, ALPHAGSM_ROOT: runtime }, encoding: "utf8", timeout: 10000,
  });
  assert.equal(fixtureChoices.status, 0,
    `The isolated game fixture could not be inspected by python3: ${fixtureChoices.error?.message ?? fixtureChoices.stderr}`);
  const fixtureMetadata = JSON.parse(fixtureChoices.stdout);
  assert.equal(fixtureMetadata.moduleId, "teamfortress2");
  assert.equal(fixtureMetadata.requiresManualSetup, false);
  for (let attempt=0;attempt<50;attempt++) {
    try { const response = await fetch("http://127.0.0.1:4446/status"); if(response.ok) break; } catch {}
    await new Promise((resolve)=>setTimeout(resolve,200));
  }
  browser=await remote({hostname:"127.0.0.1",port:4446,logLevel:"error",
    capabilities:{"tauri:options":{application:packagedApplication.application}}});
  await assertEmbeddedDesktopSession(browser);
  await browser.execute(()=>{localStorage.clear(); history.replaceState(null,"","/setup?game=teamfortress2"); window.dispatchEvent(new PopStateEvent("popstate"));});
  const continueLink=await browser.$('a=Continue with selected game');
  await continueLink.waitForDisplayed({timeout:20000});
  await continueLink.click();
  const input=await browser.$('//label[contains(.,"Server name")]/input');
  await input.waitForDisplayed({timeout:15000});
  await input.setValue("Friday night");
  const defaultFolder = await browser.$('//label[span[normalize-space()="Default folder for new servers"]]/input');
  await defaultFolder.waitForDisplayed({timeout:15000});
  await defaultFolder.setValue(path.join(temp, "data/servers"));
  await browser.$('button=Save default folder').click();
  await browser.$('button=Download & set up').waitForEnabled({timeout:15000});
  await browser.$('button=Download & set up').click();
  await browser.waitUntil(()=>existsSync(path.join(conf, "friday-night.json")),
    {timeout:15000,timeoutMsg:"GUI did not submit the named game installation"});
  await browser.$('a*=Downloads & Activity').click();
  if (env.FIXTURE_FAIL_CREATE === "1") {
    const check = await browser.$("button=Check installation");
    await check.waitForDisplayed({timeout:20000});
    await check.click();
    const retry = await browser.$("button=Retry setup");
    await retry.waitForEnabled({timeout:20000});
    await retry.click();
  }
  await browser.waitUntil(async()=> (await browser.$("body").getText()).includes("Setup complete"),{timeout:20000});
  const payload=path.join(temp,"data/servers/friday-night/server.bin");
  assert(existsSync(payload),"GUI download did not write the server payload");
  assert.equal(JSON.parse(readFileSync(path.join(conf, "friday-night.json"), "utf8")).dir,
    path.join(temp, "data/servers/friday-night"), "GUI did not use the saved default folder");
  assert.equal(readFileSync(payload,"utf8"),"sample dedicated server payload");
  if (env.FIXTURE_FAIL_CREATE === "1") assert((await browser.$("body").getText()).toLowerCase().includes("install failed"), "Retry hid the original failed download");
  await browser.waitUntil(async () => {
    const saved = await browser.executeAsync((done) => {
      window.__TAURI_INTERNALS__.invoke("load_guided_state").then(done).catch((error) => done(String(error)));
    });
    return typeof saved === "object" && String(saved["alphagsm.guidedSetupDrafts"]).includes("friday-night");
  }, { timeout: 15000, timeoutMsg: "The installation checkpoint did not reach native storage" });
  await browser.deleteSession();
  browser=await remote({hostname:"127.0.0.1",port:4446,logLevel:"error",
    capabilities:{"tauri:options":{application:packagedApplication.application}}});
  await assertEmbeddedDesktopSession(browser);
  await browser.$('a=Continue setup').waitForDisplayed({timeout:15000});
  await browser.$('a=Continue setup').click();
  await browser.$('a=Open server').waitForDisplayed({timeout:15000});
  await browser.$('a=Open server').click();
  await browser.waitUntil(async()=> (await browser.$("body").getText()).includes("friday-night"),{timeout:15000});
  const start=await browser.$('button=Start server');
  const startAction = await start.isExisting() ? start : await browser.$('button=Start');
  await startAction.waitForEnabled({timeout:15000});
  await startAction.click();
  await browser.waitUntil(()=>existsSync(path.join(temp,"data/running")),{timeout:15000});
  await browser.$('button=Check connection').click();
  await browser.waitUntil(async()=> (await browser.$("body").getText()).includes("127.0.0.1:27016"),{timeout:15000});
  assert(!(await browser.$("body").getText()).includes("127.0.0.1:27020"),"Query port was exposed as the join address");
  await browser.$('a=Browse games').click();
  await browser.$('a[aria-label="Team Fortress 2"]').click();
  const secondName = await browser.$('//label[contains(.,"Server name")]/input');
  await secondName.waitForDisplayed({timeout:15000});
  assert.equal(await secondName.getValue(), "", "A completed game reopened the old locked install draft");
  await secondName.setValue("Second match");
  await browser.$('button=Download & set up').waitForEnabled({timeout:15000});
  await browser.$('button=Download & set up').click();
  await browser.waitUntil(()=>existsSync(path.join(temp,"data/servers/second-match/server.bin")),{timeout:15000});
  assert(existsSync(payload),"Creating a second instance changed the first instance");
  console.log("PASS desktop GUI: inspect → name → download → navigate → restart → continue → start → mapped address → second instance.");
} catch (error) {
  console.error(error);
  if (isVerifiedEmbeddedSession(browser)) {
    console.error("GUI failure state:", (await browser.$("body").getText()).slice(0,6000));
    console.error("Native inspection:", await browser.executeAsync((done) => {
      window.__TAURI_INTERNALS__.invoke("inspect_local_setup", { moduleId: "teamfortress2" }).then(done).catch((e)=>done(String(e)));
    }));
    console.error("Native game choice inspection:", await browser.executeAsync((done) => {
      window.__TAURI_INTERNALS__.invoke("inspect_local_game_requirements", { moduleId: "teamfortress2" }).then(done).catch((e)=>done(String(e)));
    }));
    await browser.saveScreenshot(path.join(os.tmpdir(), "alphagsm-guided-desktop-failure.png"));
  }
  throw error;
} finally {
  if(isVerifiedEmbeddedSession(browser)) await browser.deleteSession();
  try {
    if (process.platform !== "win32") process.kill(-driverProcess.pid, "SIGTERM");
    else driverProcess.kill();
  } catch { /* Driver may already have exited. */ }
  rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}
