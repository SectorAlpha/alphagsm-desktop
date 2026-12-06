// Native diagnostic only. It never substitutes for the GUI acceptance test.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export async function probeWindowsStartup(binary, baseEnvironment, temporaryRoot) {
  if (process.platform !== "win32" || !baseEnvironment.ALPHAGSM_WINDOWS_WEBVIEW_EVIDENCE) return;
  const evidence = baseEnvironment.ALPHAGSM_WINDOWS_WEBVIEW_EVIDENCE;
  mkdirSync(evidence, { recursive: true });
  const reports = [];
  for (const mode of ["normal-path", "empty-path"]) {
    const profile = path.join(temporaryRoot, `startup-${mode}`);
    mkdirSync(profile, { recursive: true });
    const config = path.join(profile, "alphagsm.conf");
    writeFileSync(config, `[core]\nalphagsm_path=${path.join(profile, "data")}\n[runtime]\nbackend=process\n`);
    const reservation = net.createServer();
    await new Promise((resolve, reject) => reservation.listen(0, "127.0.0.1", resolve).once("error", reject));
    const port = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
    const environment = { ...baseEnvironment,
      PATH: mode === "normal-path" ? process.env.PATH : baseEnvironment.PATH,
      APPDATA: path.join(profile, "roaming"), LOCALAPPDATA: path.join(profile, "local"),
      ALPHAGSM_CONFIG_LOCATION: config, ALPHAGSM_USERCONFIG_LOCATION: path.join(profile, "user.conf"),
      TAURI_WEBVIEW_AUTOMATION: "true", WEBVIEW2_USER_DATA_FOLDER: path.join(profile, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --enable-logging --log-level=0 --log-file="${path.join(evidence, `startup-${mode}.webview.log`)}"`,
    };
    let stdout = "", stderr = "", exit = null, spawnError = null, reachable = false;
    const began = new Date().toISOString();
    const child = spawn(binary, [], { cwd: profile, env: environment, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (data) => { stdout = (stdout + data).slice(-20000); });
    child.stderr.on("data", (data) => { stderr = (stderr + data).slice(-20000); });
    child.on("error", (error) => { spawnError = String(error); });
    child.on("exit", (code, signal) => { exit = { code, signal }; });
    try {
      for (let attempt = 0; attempt < 16 && exit === null && !spawnError; attempt++) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(500) });
          if (response.ok) { reachable = true; break; }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const diagnostics = child.pid ? spawnSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", fileURLToPath(new URL("../../scripts/windows-startup-diagnostics.ps1", import.meta.url)),
          "-OwnedProcessId", String(child.pid), "-StartedAt", began],
        { encoding: "utf8", timeout: 12000, windowsHide: true, maxBuffer: 1024 * 1024 }) : null;
      reports.push({ mode, processId: child.pid, began, debuggerReachable: reachable, exit, spawnError, stdout, stderr,
        diagnostics: diagnostics ? { output: diagnostics.stdout, error: diagnostics.stderr, status: diagnostics.status } : null });
    } finally {
      if (child.pid) spawnSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/taskkill.exe"),
        ["/pid", String(child.pid), "/T", "/F"], { timeout: 10000, windowsHide: true, stdio: "ignore" });
      writeFileSync(path.join(evidence, "startup.json"), `${JSON.stringify(reports, null, 2)}\n`);
    }
  }
  console.log("Windows native startup probes:", JSON.stringify(reports.map(({ mode, debuggerReachable, exit, spawnError }) => ({ mode, debuggerReachable, exit, spawnError }))));
}
