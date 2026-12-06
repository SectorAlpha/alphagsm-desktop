import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, it } from "node:test";
import { waitForRetainedWindowsProfile, windowsProfileObserverCommand } from "./windows-profile-readiness.mjs";

const roots = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function fixture({ nested = false } = {}) {
  const profileRoot = mkdtempSync(path.join(os.tmpdir(), "alphagsm-real-game-gui-"));
  roots.push(profileRoot);
  const userDataFolder = path.join(profileRoot, "webview");
  const profile = nested ? path.join(userDataFolder, "EBWebView") : userDataFolder;
  mkdirSync(path.join(profile, "Default"), { recursive: true });
  const applicationPath = path.join(profileRoot, "alphagsm-desktop.exe");
  writeFileSync(applicationPath, "owned test executable");
  const preferences = path.join(profile, "Default", "Preferences");
  const localState = path.join(profile, "Local State");
  const originalPreferences = '{"private-test-marker":"retained-preferences"}';
  const originalLocalState = '{"private-test-marker":"retained-state"}';
  writeFileSync(preferences, originalPreferences);
  writeFileSync(localState, originalLocalState);
  let elapsed = 0;
  let polls = 0;
  const observeProcesses = async () => { polls++; return { available: true, appCount: 0, webviewCount: 0 }; };
  return { profileRoot, userDataFolder, applicationPath, preferences, localState,
    originalPreferences, originalLocalState, observeProcesses,
    now: () => elapsed, pause: async (ms) => { elapsed += ms; },
    timeoutMs: 40, intervalMs: 10, get polls() { return polls; } };
}

it("reuses valid retained JSON after the owned process observer confirms exit", async () => {
  const f = fixture();
  const result = await waitForRetainedWindowsProfile(f);
  assert.equal(result.ready, true);
  assert.equal(result.processes.appCount, 0);
  assert.equal(result.profiles.length, 1);
  assert.equal(readFileSync(f.preferences, "utf8"), f.originalPreferences);
  assert.equal(readFileSync(f.localState, "utf8"), f.originalLocalState);
});

it("recognizes the WebView2 EBWebView profile without creating a fresh profile", async () => {
  const f = fixture({ nested: true });
  assert.equal((await waitForRetainedWindowsProfile(f)).ready, true);
  assert.equal(readFileSync(f.localState, "utf8"), f.originalLocalState);
});

it("does not reconnect while Local State is empty even after app exit", async () => {
  const f = fixture();
  writeFileSync(f.localState, "");
  let reconnected = false;
  const pause = f.pause;
  f.pause = async (ms) => {
    assert.equal(reconnected, false);
    if (f.now() === 10) writeFileSync(f.localState, f.originalLocalState);
    await pause(ms);
  };
  await waitForRetainedWindowsProfile(f);
  reconnected = true;
  assert.equal(f.now(), 20);
  assert.equal(reconnected, true);
});

for (const processKey of ["appCount", "webviewCount"]) {
  it(`does not reconnect while owned ${processKey} is active despite valid JSON`, async () => {
    const f = fixture();
    f.observeProcesses = async () => ({ available: true, appCount: 0, webviewCount: 0, [processKey]: f.now() < 20 ? 1 : 0 });
    const result = await waitForRetainedWindowsProfile(f);
    assert.equal(f.now(), 20);
    assert.equal(result.ready, true);
  });
}

for (const contents of ["", "{", "[]", "null"]) {
  it(`fails at the bounded deadline for invalid retained JSON ${JSON.stringify(contents)}`, async () => {
    const f = fixture();
    writeFileSync(f.localState, contents);
    await assert.rejects(waitForRetainedWindowsProfile(f), (error) => {
      assert.match(error.message, /retained Windows profile was not released/);
      assert(!error.message.includes(f.profileRoot));
      assert(!error.message.includes("private-test-marker"));
      return true;
    });
    assert.equal(f.now(), f.timeoutMs);
    assert.equal(readFileSync(f.localState, "utf8"), contents);
  });
}

it("never treats process-query unavailability as exit", async () => {
  const f = fixture();
  f.observeProcesses = async () => { throw new Error("private-process-error-marker"); };
  await assert.rejects(waitForRetainedWindowsProfile(f), (error) => {
    assert(!error.message.includes("private-process-error-marker"));
    assert.match(error.message, /"available":false/);
    return true;
  });
  assert.equal(f.now(), f.timeoutMs);
});

it("bounds a process observer that never responds", { timeout: 1000 }, async () => {
  const f = fixture();
  delete f.now;
  delete f.pause;
  f.timeoutMs = 20;
  f.observeProcesses = () => new Promise(() => {});
  await assert.rejects(waitForRetainedWindowsProfile(f), /retained Windows profile was not released/);
});

it("requires both retained pairs when the driver root and EBWebView both exist", async () => {
  const f = fixture();
  const nested = path.join(f.userDataFolder, "EBWebView");
  mkdirSync(path.join(nested, "Default"), { recursive: true });
  writeFileSync(path.join(nested, "Default", "Preferences"), "{}");
  writeFileSync(path.join(nested, "Local State"), "");
  await assert.rejects(waitForRetainedWindowsProfile(f));
  assert.equal(f.now(), f.timeoutMs);
});

it("rejects a profile outside the exact owned webview directory before observing processes", async () => {
  const f = fixture();
  f.userDataFolder = f.profileRoot;
  await assert.rejects(waitForRetainedWindowsProfile(f), /owned Windows profile/);
  assert.equal(f.polls, 0);
});

it("rejects retained files that escape through a linked directory", async () => {
  const f = fixture();
  const outside = path.join(f.profileRoot, "outside-state");
  mkdirSync(outside);
  writeFileSync(path.join(outside, "Preferences"), "{}");
  rmSync(path.dirname(f.preferences), { recursive: true });
  symlinkSync(outside, path.dirname(f.preferences), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(waitForRetainedWindowsProfile(f));
  assert.equal(f.now(), f.timeoutMs);
});

it("uses fixed WinPS and OS modules without interpolating profile inputs or mutating parent env", () => {
  const env = { SystemRoot: "C:\\Windows", pSmOdUlEpAtH: "private-core-modules", PRESERVE_MARKER: "yes" };
  const original = { ...env };
  const command = windowsProfileObserverCommand({ applicationPath: "C:\\owned\\alphagsm-desktop.exe", userDataFolder: 'C:\\owned space\\webview', env });
  assert.equal(command.executable, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(command.env.PSModulePath, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules");
  assert.equal(command.env.pSmOdUlEpAtH, undefined);
  assert.equal(command.env.PRESERVE_MARKER, "yes");
  assert.equal(command.env.ALPHAGSM_PROFILE_OBSERVER_UDF, 'C:\\owned space\\webview');
  assert.equal(command.env.ALPHAGSM_PROFILE_OBSERVER_UDF_CANONICAL, 'C:\\owned space\\webview');
  assert(!command.args.join(" ").includes("owned"));
  assert.deepEqual(env, original);
});

it("passes only the configured and verified canonical aliases to the fixed observer", () => {
  const command = windowsProfileObserverCommand({ env: { SystemRoot: "C:\\Windows" },
    applicationPath: "D:\\owned\\alphagsm-desktop.exe", applicationCanonicalPath: "D:\\owned\\alphagsm-desktop.exe",
    userDataFolder: "C:\\Users\\RUNNER~1\\owned\\webview", userDataCanonicalFolder: "C:\\Users\\runneradmin\\owned\\webview" });
  assert.equal(command.env.ALPHAGSM_PROFILE_OBSERVER_UDF, "C:\\Users\\RUNNER~1\\owned\\webview");
  assert.equal(command.env.ALPHAGSM_PROFILE_OBSERVER_UDF_CANONICAL, "C:\\Users\\runneradmin\\owned\\webview");
});
