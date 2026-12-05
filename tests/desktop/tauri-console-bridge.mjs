import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { remote } from "webdriverio";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const tauriDriverPath = process.env.TAURI_DRIVER_PATH ?? path.join(os.homedir(), ".cargo", "bin", "tauri-driver");
const appBinaryPath = path.join(repoRoot, "src-tauri", "target", "debug", binaryName("alphagsm-desktop"));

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

  buildDesktopApp();

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "alphagsm-desktop-console-"));
  const fakeRoot = path.join(tempRoot, "fake-alphagsm");
  const fakeBinDir = path.join(fakeRoot, "bin");
  mkdirSync(fakeBinDir, { recursive: true });
  writeFileSync(path.join(fakeRoot, "alphagsm.conf-template"), "# desktop harness marker\n", "utf8");
  writeFileSync(path.join(fakeRoot, "alphagsm.conf"), "[core]\n", "utf8");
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

    await browser.waitUntil(
      async () =>
        browser.execute(() => Boolean(window.__TAURI_INTERNALS__ && document.readyState === "complete")),
      {
        timeout: 60_000,
        timeoutMsg: "Tauri webview did not finish loading.",
      },
    );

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
          return invoke("send_local_server_console_input", {
            sessionId,
            input: "status",
          })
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

    console.log("Desktop console bridge test passed.");
  } finally {
    if (browser) {
      await browser.deleteSession().catch(() => undefined);
    }
    if (driverProcess) {
      driverProcess.kill("SIGTERM");
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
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
