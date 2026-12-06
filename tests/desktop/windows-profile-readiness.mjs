// Read-only Windows acceptance-test gate. Never repairs or replaces retained state.
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const unavailable = () => ({ available: false, appCount: 0, webviewCount: 0 });
const script = fileURLToPath(new URL("./windows-profile-processes.ps1", import.meta.url));

export function windowsProfileObserverCommand({ applicationPath, applicationCanonicalPath = applicationPath,
  userDataFolder, userDataCanonicalFolder = userDataFolder, env = process.env }) {
  const systemRoot = Object.entries(env).find(([key]) => key.toLowerCase() === "systemroot")?.[1];
  if (!systemRoot || !path.win32.isAbsolute(systemRoot)) throw new Error("The Windows profile observer needs the fixed OS PowerShell.");
  const psHome = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0");
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => key.toLowerCase() !== "psmodulepath" && !key.toLowerCase().startsWith("alphagsm_profile_observer_")));
  childEnv.PSModulePath = path.win32.join(psHome, "Modules");
  childEnv.ALPHAGSM_PROFILE_OBSERVER_APP = applicationPath;
  childEnv.ALPHAGSM_PROFILE_OBSERVER_APP_CANONICAL = applicationCanonicalPath;
  childEnv.ALPHAGSM_PROFILE_OBSERVER_UDF = userDataFolder;
  childEnv.ALPHAGSM_PROFILE_OBSERVER_UDF_CANONICAL = userDataCanonicalFolder;
  return { executable: path.win32.join(psHome, "powershell.exe"),
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], env: childEnv };
}

function summary(value) {
  if (value?.available !== true || ![value.appCount, value.webviewCount].every((count) => Number.isSafeInteger(count) && count >= 0)) return unavailable();
  return { available: true, appCount: value.appCount, webviewCount: value.webviewCount };
}

export function observeWindowsProfileProcesses(options, { timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      const command = windowsProfileObserverCommand(options);
      child = spawn(command.executable, command.args, { env: command.env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch { resolve(unavailable()); return; }
    let output = "";
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => { child.kill(); finish(unavailable()); }, timeoutMs);
    child.stdout.on("data", (data) => {
      output += data.toString("utf8");
      if (output.length > 8192) { child.kill(); finish(unavailable()); }
    });
    child.once("error", () => finish(unavailable()));
    child.once("close", (code) => {
      try { finish(code === 0 ? summary(JSON.parse(output.replace(/^\uFEFF/, ""))) : unavailable()); }
      catch { finish(unavailable()); }
    });
  });
}

function ownedPaths({ profileRoot, userDataFolder, applicationPath }) {
  try {
    const root = realpathSync(profileRoot);
    const udf = realpathSync(userDataFolder);
    const app = realpathSync(applicationPath);
    if (lstatSync(profileRoot).isSymbolicLink() || lstatSync(userDataFolder).isSymbolicLink()
      || path.dirname(root) !== realpathSync(os.tmpdir()) || !path.basename(root).startsWith("alphagsm-real-game-gui-")
      || udf !== path.join(root, "webview") || path.basename(app).toLowerCase() !== "alphagsm-desktop.exe"
      || !lstatSync(app).isFile()) throw new Error();
    return { root, udf, app };
  } catch { throw new Error("The retained profile check requires the exact owned Windows profile and app."); }
}

function inspectJson(file, udf) {
  const result = { readable: false, valid: false, bytes: 0 };
  try {
    const relative = path.relative(udf, file);
    let current = udf;
    for (const part of relative.split(path.sep)) {
      current = path.join(current, part);
      if (lstatSync(current).isSymbolicLink()) return result;
    }
    const stat = lstatSync(file);
    result.bytes = stat.size;
    if (!stat.isFile() || stat.size === 0 || stat.size > 16 * 1024 * 1024) return result;
    const content = readFileSync(file, "utf8");
    result.readable = true;
    const value = JSON.parse(content);
    result.valid = value !== null && typeof value === "object" && !Array.isArray(value);
  } catch { /* Files may still be locked or being replaced during runtime shutdown. */ }
  return result;
}

function inspectProfiles(udf) {
  return [udf, path.join(udf, "EBWebView")].flatMap((profile) => {
    const preferences = path.join(profile, "Default", "Preferences");
    const localState = path.join(profile, "Local State");
    if (!existsSync(preferences) && !existsSync(localState)) return [];
    return [{ preferences: inspectJson(preferences, udf), localState: inspectJson(localState, udf) }];
  });
}

export async function waitForRetainedWindowsProfile(options) {
  const { udf, app } = ownedPaths(options);
  const { timeoutMs = 20000, intervalMs = 100, now = () => performance.now(), pause: sleep = pause,
    observeProcesses = (limits) => observeWindowsProfileProcesses({ applicationPath: path.resolve(options.applicationPath),
      applicationCanonicalPath: app, userDataFolder: path.resolve(options.userDataFolder), userDataCanonicalFolder: udf }, limits) } = options;
  if (!(timeoutMs > 0 && timeoutMs <= 20000 && intervalMs > 0)) throw new Error("Invalid Windows profile readiness budget.");
  const deadline = now() + timeoutMs;
  let result = { ready: false, processes: unavailable(), profiles: [] };
  while (now() < deadline) {
    let processes;
    let queryTimer;
    try {
      const remaining = Math.max(1, deadline - now());
      processes = summary(await Promise.race([
        Promise.resolve().then(() => observeProcesses({ timeoutMs: remaining })),
        new Promise((resolve) => { queryTimer = setTimeout(() => resolve(unavailable()), remaining); }),
      ]));
    } catch { processes = unavailable(); }
    finally { clearTimeout(queryTimer); }
    const profiles = inspectProfiles(udf);
    const ready = processes.available && processes.appCount === 0 && processes.webviewCount === 0
      && profiles.length > 0 && profiles.every((profile) => profile.preferences.valid && profile.localState.valid);
    result = { ready, processes, profiles };
    if (ready && now() < deadline) return result;
    const remaining = deadline - now();
    if (remaining > 0) await sleep(Math.min(intervalMs, remaining));
  }
  throw new Error(`The retained Windows profile was not released within its readiness budget: ${JSON.stringify(result)}`);
}
