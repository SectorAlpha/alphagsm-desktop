import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { terminateOwnedDriver } from "./console-harness-cleanup.mjs";

async function ownedChild(script, t) {
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  });
  await once(child, "message");
  return child;
}

test("cleanup waits for the owned child's delayed graceful exit", { skip: process.platform === "win32", timeout: 5000 }, async (t) => {
  const child = await ownedChild("process.on('SIGTERM', () => setTimeout(() => process.exit(0), 60)); process.send('ready'); setInterval(() => {}, 1000);", t);
  await terminateOwnedDriver(child, { graceMs: 1000, killMs: 1000 });
  assert.equal(child.exitCode, 0);
  assert.equal(child.signalCode, null);
  assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
});

test("cleanup escalates an actual child that ignores SIGTERM and waits for its exit", { skip: process.platform === "win32", timeout: 5000 }, async (t) => {
  const child = await ownedChild("process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);", t);
  await terminateOwnedDriver(child, { graceMs: 40, killMs: 1000 });
  assert.equal(child.signalCode, "SIGKILL");
  assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
});

test("cleanup accepts an already exited owned child", { timeout: 5000 }, async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await once(child, "exit");
  await terminateOwnedDriver(child);
  assert.equal(child.exitCode, 0);
});
