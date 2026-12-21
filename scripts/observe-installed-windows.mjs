// Observe the WebView in the unique profile assigned to this installed process.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const [, , owner, binary, profile] = process.argv;
if (!/^[1-9]\d*$/.test(owner)) throw new Error("Invalid app PID");
const deadline = Date.now() + 65000;
const portFiles = ["DevToolsActivePort", "EBWebView/DevToolsActivePort"].map((file) => path.join(profile, file));

async function connectToOwnedWebView() {
  while (Date.now() < deadline) {
    process.kill(Number(owner), 0);
    for (const file of portFiles) {
      try {
        const [port, endpoint] = readFileSync(file, "utf8").trim().split(/\r?\n/);
        if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[\w-]+$/.test(endpoint)) continue;
        return await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, { timeout: 3000 });
      } catch (error) {
        if (error.code && error.code !== "ENOENT" && error.code !== "EBUSY") throw error;
      }
    }
    await delay(200);
  }
  throw new Error("The WebView2 in the owned profile never opened its debugger");
}

const browser = await connectToOwnedWebView();
try {
  let page;
  while (!page && Date.now() < deadline) {
    for (const context of browser.contexts()) {
      page = context.pages().find((candidate) => /^https?:\/\/tauri\.localhost\//.test(candidate.url()));
      if (page) break;
    }
    if (!page) await delay(200);
  }
  if (!page) throw new Error("The installed app never opened an embedded Tauri page");
  await page.getByRole("heading", { level: 1, name: "Server Library", exact: true }).waitFor({ timeout: 20000 });
  const rendered = await page.evaluate(() => ({
    title: document.title,
    ready: document.readyState === "complete",
    bridge: typeof window.__TAURI_INTERNALS__?.invoke === "function",
  }));
  if (rendered.title !== "alphagsm-desktop" || !rendered.ready || !rendered.bridge) {
    throw new Error("The rendered page did not have the installed desktop identity");
  }

  // MainWindowHandle selects a visible top-level window owned by this PID.
  const command = [
    `$app = Get-Process -Id ${owner} -ErrorAction Stop`,
    "$app.Refresh()",
    "[pscustomobject]@{path=$app.Path; handle=$app.MainWindowHandle.ToInt64(); title=$app.MainWindowTitle; responding=$app.Responding} | ConvertTo-Json -Compress",
  ].join("; ");
  const result = JSON.parse(execFileSync("powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", timeout: 10000 }).trim().replace(/^\uFEFF/, ""));
  if (realpathSync.native(result.path).toLowerCase() !== realpathSync.native(binary).toLowerCase() ||
      !result.handle || !result.responding || result.title !== "alphagsm-desktop") {
    throw new Error("The installed process did not own a responding alphagsm-desktop main window");
  }
  console.log(JSON.stringify({ pid: Number(owner), executable: result.path, windowHandle: result.handle,
    title: result.title, heading: "Server Library", bridge: rendered.bridge }));
} finally {
  await browser.close();
}
