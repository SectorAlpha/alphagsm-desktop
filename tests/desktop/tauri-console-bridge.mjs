import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote } from "webdriverio";
import { assertEmbeddedDesktopSession } from "./embedded-session-guard.mjs";
import { terminateOwnedDriver } from "./console-harness-cleanup.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const tauriDriverPath = process.env.TAURI_DRIVER_PATH ?? path.join(os.homedir(), ".cargo", "bin", "tauri-driver");
const appBinaryPath = process.env.ALPHAGSM_DESKTOP_BINARY ?? path.join(repoRoot, "src-tauri", "target", "debug", binaryName("alphagsm-desktop"));

async function main() {
  const nativeDriverPath = resolveNativeDriverPath();
  if (!nativeDriverPath) {
    throw new Error(
      "WebKitWebDriver is required for Linux Tauri desktop tests. Install `webkit2gtk-driver` and ensure `WebKitWebDriver` is on PATH.",
    );
  }

  if (!existsSync(tauriDriverPath)) {
    throw new Error(`tauri-driver was not found at ${tauriDriverPath}`);
  }

  if (process.env.ALPHAGSM_DESKTOP_BINARY) {
    assert(existsSync(appBinaryPath), "The selected desktop executable must exist.");
  } else {
    buildDesktopApp();
  }

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "alphagsm-desktop-console-"));
  const fakeRoot = path.join(tempRoot, "fake-alphagsm");
  const fakeBinDir = path.join(fakeRoot, "bin");
  mkdirSync(fakeBinDir, { recursive: true });
  mkdirSync(path.join(fakeRoot, "data/conf"), { recursive: true });
  writeFileSync(path.join(fakeRoot, "alphagsm.conf-template"), "# desktop harness marker\n", "utf8");
  writeFileSync(path.join(fakeRoot, "alphagsm.conf"), `[core]\nalphagsm_path=${path.join(fakeRoot, "data")}\nuserconf=${path.join(fakeRoot, "user.conf")}\n[server]\ndatapath=${path.join(fakeRoot, "data/conf")}\n[runtime]\nbackend=process\n`, "utf8");
  writeFileSync(path.join(fakeRoot, "user.conf"), "# owned console fixture\n", "utf8");
  writeFakeAlphaGsm(path.join(fakeBinDir, binaryName("alphagsm")));

  let driverProcess;
  let browser;

  try {
    driverProcess = startTauriDriver(nativeDriverPath, fakeBinDir, fakeRoot);
    await waitForDriver(driverProcess);

    browser = await remote({
      hostname: "127.0.0.1",
      port: 4444,
      logLevel: "error",
      capabilities: {
        "tauri:options": {
          application: appBinaryPath,
        },
      },
    });

    await assertEmbeddedDesktopSession(browser);

    const statusResult = await browser.executeAsync((done) => {
      window.__TAURI_INTERNALS__
        .invoke("run_local_server_command", {
          serverId: "mc-local",
          command: "status",
        })
        .then((result) => done({ ok: true, result }))
        .catch((error) => done({ ok: false, error: String(error) }));
    });

    assert.equal(statusResult.ok, true, statusResult.error ?? "status command failed");
    assert.equal(statusResult.result.success, true);
    assert.match(statusResult.result.stdout, /status:mc-local:status/);

    await assertInventoryRespondsDuringStop(browser, fakeRoot);
    await assertBackupRestoreRoundTrip(browser, fakeRoot);

    const consoleResult = await browser.executeAsync((done) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const transformCallback = window.__TAURI_INTERNALS__.transformCallback;
      const chunks = [];
      let eventId;
      let sessionId;

      const unlisten = async () => {
        if (eventId == null) {
          return;
        }

        window.__TAURI_EVENT_PLUGIN_INTERNALS__?.unregisterListener?.(
          "alphagsm-console-output",
          eventId,
        );

        await invoke("plugin:event|unlisten", {
          event: "alphagsm-console-output",
          eventId,
        }).catch(() => undefined);
      };

      invoke("plugin:event|listen", {
        event: "alphagsm-console-output",
        target: { kind: "Any" },
        handler: transformCallback((event) => {
          if (event?.payload?.chunk) {
            chunks.push(event.payload.chunk);
          }
        }),
      })
        .then((id) => {
          eventId = id;
          return invoke("connect_local_server_console", {
            serverId: "mc-local",
          });
        })
        .then((launch) => {
          sessionId = launch.sessionId;
          // The bridge holds console output until the view says its listeners are ready.
          return invoke("local_server_console_ready", { sessionId })
            .then(() =>
              invoke("send_local_server_console_input", {
                sessionId,
                input: "status",
              }),
            )
            .then(() =>
              invoke("send_local_server_console_input", {
                sessionId,
                input: "exit",
              }),
            )
            .then(() => new Promise((resolve) => window.setTimeout(resolve, 300)))
            .then(() =>
              invoke("close_local_server_console_session", {
                sessionId,
              }).catch(() => undefined),
            )
            .then(() => unlisten())
            .then(() => done({ ok: true, launch, chunks }));
        })
        .catch((error) => {
          const cleanup = sessionId
            ? invoke("close_local_server_console_session", { sessionId }).catch(() => undefined)
            : Promise.resolve();

          cleanup
            .then(() => unlisten())
            .then(() => done({ ok: false, error: String(error), chunks }));
        });
    });

    assert.equal(consoleResult.ok, true, consoleResult.error ?? "console session failed");
    assert.equal(consoleResult.launch.launched, true);
    assert.match(consoleResult.launch.commandPreview, /mc-local connect/);
    assert.match(consoleResult.chunks.join(""), /connected:mc-local/);
    assert.match(consoleResult.chunks.join(""), /input:status/);

  } finally {
    // Release the owned fake command even when IPC or an assertion fails.
    writeFileSync(path.join(fakeRoot, "stop-release"), "release\n");
    if (browser) {
      await browser.deleteSession().catch(() => undefined);
    }
    if (driverProcess) {
      await terminateOwnedDriver(driverProcess, { fixtureRoot: fakeRoot });
    }
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  console.log("Desktop console bridge test passed.");
}

async function assertBackupRestoreRoundTrip(browser, fixtureRoot) {
  const game = path.join(fixtureRoot, "game");
  mkdirSync(game, { recursive: true });
  const payload = path.join(game, "world.txt");
  writeFileSync(payload, "verified original world bytes\n");
  writeFileSync(path.join(fixtureRoot, "data/conf/mc-local.json"), JSON.stringify({module:"minecraft.vanilla",runtime:"process",dir:game,exe_name:"server.jar"}));
  await browser.execute(() => { history.pushState(null, "", "/backups"); window.dispatchEvent(new PopStateEvent("popstate")); });
  const backup = await browser.$("button=Run Backup");
  await backup.waitForEnabled({ timeout: 15000 });
  await backup.click();
  await browser.waitUntil(() => existsSync(path.join(game, "full fixture.zip")), { timeout: 15000 });
  await browser.$('option=full fixture.zip').waitForExist({ timeout: 15000 });
  await browser.$("#backup-archive").selectByVisibleText("full fixture.zip");
  writeFileSync(payload, "changed world bytes\n");
  await browser.$("button=Run Restore").click();
  const dialog = await browser.$('[role="dialog"]');
  assert.match(await dialog.getText(), /mc-local/);
  assert.match(await dialog.getText(), /full fixture.zip/);
  await browser.$("button=Cancel").click();
  assert.equal(await browser.execute(() => document.activeElement?.textContent), "Run Restore");
  assert.equal(readFileSync(payload, "utf8"), "changed world bytes\n");
  await browser.$("button=Run Restore").click();
  await browser.$("button=Confirm restore").click();
  await browser.waitUntil(() => readFileSync(payload, "utf8") === "verified original world bytes\n", { timeout: 15000 });
  await browser.waitUntil(async () => (await browser.$("body").getText()).includes("Restore complete: full fixture.zip"), { timeout: 15000 });
  writeFileSync(path.join(game, "fail-backup"), "failure injection");
  await backup.waitForEnabled({ timeout: 15000 });
  await backup.click();
  await browser.waitUntil(async () => browser.execute(() => JSON.parse(localStorage.getItem("alphagsm.jobHistory") || "[]").some((job) => job.command === "backup" && job.serverId === "mc-local" && job.status === "failed" && job.exitCode === 9)), { timeout: 15000 });
  assert.equal(readFileSync(path.join(game, "full fixture.zip"), "utf8"), "verified original world bytes\n");
  console.log("Native recovery UI verified exact archive restore, cancellation focus, fixture bytes and failed Activity job.");
}

async function assertInventoryRespondsDuringStop(browser, fakeRoot) {
  const inventory = browser.executeAsync((done) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    let stopFinished = false;
    window.__alphaGsmConsoleStop = invoke("run_local_server_command", { serverId: "mc-local", command: "stop" })
      .then((result) => ({ ok: true, result }), () => ({ ok: false }))
      .then((result) => { stopFinished = true; return result; });
    window.setTimeout(() => {
      invoke("discover_local_environment")
        .then((result) => done({ ok: true, inventory: Array.isArray(result.servers), stopPending: !stopFinished }))
        .catch(() => done({ ok: false }));
    }, 50);
  });
  let beforeRelease;
  let deadline;
  try {
    const startedAt = Date.now();
    while (!existsSync(path.join(fakeRoot, "stop-entered")) && Date.now() - startedAt < 10000) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert(existsSync(path.join(fakeRoot, "stop-entered")), "The owned delayed Stop command did not enter its fixture.");
    beforeRelease = await Promise.race([
      inventory.then((result) => ({ completed: true, result })),
      new Promise((resolve) => { deadline = setTimeout(() => resolve({ completed: false }), 5000); }),
    ]);
  } finally {
    clearTimeout(deadline);
    writeFileSync(path.join(fakeRoot, "stop-release"), "release\n");
  }
  const result = await inventory;
  const stopped = await browser.executeAsync((done) => window.__alphaGsmConsoleStop.then(done));
  assert.equal(stopped.ok, true, "The owned Stop invocation failed.");
  assert.equal(stopped.result.success, true, "The owned Stop command did not finish after release.");
  assert.equal(beforeRelease.completed, true, "Read-only inventory IPC was blocked while Stop was pending.");
  assert.equal(result.ok && result.inventory, true, "The read-only inventory command failed.");
  assert.equal(result.stopPending, true, "Inventory only responded after Stop finished.");
  console.log("Read-only inventory IPC responded while Stop was pending; Stop then finished after release.");
}

function buildDesktopApp() {
  const result = spawnSync("npx", ["tauri", "build", "--debug", "--no-bundle"], {
    cwd: repoRoot,
    env: { ...process.env, ALPHAGSM_SOURCE_ONLY_TEST_BUILD: "1" },
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  if (result.status !== 0) {
    throw new Error(`Failed to build debug Tauri app (exit ${result.status ?? "unknown"}).`);
  }

  if (!existsSync(appBinaryPath)) {
    throw new Error(`Expected Tauri debug app binary at ${appBinaryPath}`);
  }
}

function startTauriDriver(nativeDriverPath, fakeBinDir, fakeRoot) {
  const env = { ...process.env };
  delete env.LD_LIBRARY_PATH;
  delete env.GTK_PATH;
  delete env.GIO_MODULE_DIR;
  delete env.SNAP;
  delete env.SNAP_NAME;
  delete env.SNAP_REVISION;
  delete env.SNAP_ARCH;
  delete env.SNAP_DATA;
  delete env.SNAP_COMMON;
  delete env.SNAP_USER_DATA;
  delete env.SNAP_USER_COMMON;
  delete env.XDG_DATA_DIRS;

  const driver = spawn(
    tauriDriverPath,
    ["--native-driver", nativeDriverPath],
    {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...env,
        PATH: `${fakeBinDir}${path.delimiter}${env.PATH ?? ""}`,
        ALPHAGSM_CONFIG_LOCATION: path.join(fakeRoot, "alphagsm.conf"),
        ALPHAGSM_USERCONFIG_LOCATION: path.join(fakeRoot, "user.conf"),
        ALPHAGSM_CONSOLE_FIXTURE_ROOT: fakeRoot,
        XDG_CONFIG_HOME: path.join(fakeRoot, "config"),
        XDG_DATA_HOME: path.join(fakeRoot, "app-data"),
        XDG_CACHE_HOME: path.join(fakeRoot, "cache"),
      },
    },
  );

  driver.stdout.on("data", (chunk) => process.stdout.write(String(chunk)));
  driver.stderr.on("data", (chunk) => process.stderr.write(String(chunk)));

  return driver;
}

async function waitForDriver(driverProcess) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < 15_000) {
    if (driverProcess.exitCode != null) {
      throw new Error(`tauri-driver exited early with code ${driverProcess.exitCode}`);
    }

    if (await isPortOpen(4444)) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error("Timed out waiting for tauri-driver to accept connections.");
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });

    socket.once("connect", () => {
      socket.end();
      resolve(true);
    });

    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function resolveNativeDriverPath() {
  const candidates = [
    process.env.WEBKIT_WEBDRIVER_PATH,
    process.env.WEBKIT_WEBDRIVER,
    "/usr/bin/WebKitWebDriver",
    "/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebDriver",
    "/usr/libexec/webkit2gtk-4.1/WebKitWebDriver",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function writeFakeAlphaGsm(commandPath) {
  const script = `#!/usr/bin/env bash
set -euo pipefail
server_id="\${1:-}"
command_name="\${2:-}"
if [[ "$command_name" == "status" ]]; then
  printf 'status:%s:%s\n' "$server_id" "$command_name"
  exit 0
fi
if [[ "$command_name" == "backup" ]]; then
  if [[ -f "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/game/fail-backup" ]]; then
    printf 'Archive creation failed\\n' >&2
    exit 9
  fi
  /bin/cp "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/game/world.txt" "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/game/full fixture.zip"
  printf 'Backup complete\\n'
  exit 0
fi
if [[ "$command_name" == "restore" ]]; then
  if [[ -z "\${3:-}" ]]; then
    if [[ -f "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/game/full fixture.zip" ]]; then
      printf '[0]  full  2026-12-13 12:00:00  (full fixture.zip)\\n'
    else
      printf 'No backups found.\\n'
    fi
    exit 0
  fi
  [[ "$3" == "full fixture.zip" ]] || exit 8
  /bin/cp "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/game/$3" "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/game/world.txt"
  printf 'Restore complete: %s\\n' "$3"
  exit 0
fi
if [[ "$command_name" == "stop" ]]; then
  : > "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/stop-entered"
  for ((attempt=0; attempt<400; attempt++)); do
    if [[ -f "$ALPHAGSM_CONSOLE_FIXTURE_ROOT/stop-release" ]]; then
      printf 'stopped:%s\n' "$server_id"
      exit 0
    fi
    /bin/sleep 0.05
  done
  printf 'Owned delayed Stop fixture was not released.\n' >&2
  exit 1
fi
if [[ "$command_name" == "connect" ]]; then
  printf 'connected:%s\n' "$server_id"
  while IFS= read -r line; do
    printf 'input:%s\n' "$line"
    if [[ "$line" == "exit" ]]; then
      exit 0
    fi
  done
  exit 0
fi
printf 'unsupported:%s:%s\n' "$server_id" "$command_name" >&2
exit 1
`;

  writeFileSync(commandPath, script, "utf8");
  chmodSync(commandPath, 0o755);
}

function binaryName(base) {
  return process.platform === "win32" ? `${base}.exe` : base;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
